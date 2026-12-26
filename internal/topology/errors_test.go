package topology_test

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"testing"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// istioOutcomeSample is one canned sample on the frontend -> backend edge.
type istioOutcomeSample struct {
	labels map[string]string
	rate   string
}

func istioOutcomeResult(t *testing.T, samples []istioOutcomeSample) string {
	t.Helper()
	type result struct {
		Metric map[string]string `json:"metric"`
		Value  []any             `json:"value"`
	}
	results := make([]result, 0, len(samples))
	for _, s := range samples {
		metric := map[string]string{
			"source_workload":                "frontend",
			"source_workload_namespace":      "mesh-frontend",
			"destination_workload":           "backend",
			"destination_workload_namespace": "mesh-backend",
			"connection_security_policy":     "mutual_tls",
		}
		maps.Copy(metric, s.labels)
		results = append(results, result{Metric: metric, Value: []any{1700000000, s.rate}})
	}
	body, err := json.Marshal(map[string]any{
		"status": "success",
		"data":   map[string]any{"resultType": "vector", "result": results},
	})
	if err != nil {
		t.Fatalf("marshalling canned response: %v", err)
	}
	return string(body)
}

func http1(code string) map[string]string {
	return map[string]string{"__name__": "istio_requests_total", "request_protocol": "http", "response_code": code}
}

func grpc(code, status string) map[string]string {
	labels := map[string]string{"__name__": "istio_requests_total", "request_protocol": "grpc", "response_code": code}
	if status != "" {
		labels["grpc_response_status"] = status
	}
	return labels
}

func TestBuildTopology_Istio_Outcomes(t *testing.T) {
	tests := []struct {
		name          string
		samples       []istioOutcomeSample
		wantErrorRate float64
		wantOutcomes  map[string]float64
		wantRate      float64
	}{
		{
			name:          "all 2xx has zero errors",
			samples:       []istioOutcomeSample{{http1("200"), "3"}, {http1("204"), "2"}},
			wantErrorRate: 0,
			wantOutcomes:  map[string]float64{"2xx": 5},
			wantRate:      5,
		},
		{
			name:          "mixed 2xx and 5xx",
			samples:       []istioOutcomeSample{{http1("200"), "9"}, {http1("503"), "1"}},
			wantErrorRate: 1,
			wantOutcomes:  map[string]float64{"2xx": 9, "5xx": 1},
			wantRate:      10,
		},
		{
			name:          "4xx is not an error",
			samples:       []istioOutcomeSample{{http1("200"), "6"}, {http1("404"), "2"}},
			wantErrorRate: 0,
			wantOutcomes:  map[string]float64{"2xx": 6, "4xx": 2},
			wantRate:      8,
		},
		{
			name:          "gRPC non-zero status with HTTP 200 is a gRPC error",
			samples:       []istioOutcomeSample{{grpc("200", "0"), "8"}, {grpc("200", "14"), "2"}},
			wantErrorRate: 2,
			wantOutcomes:  map[string]float64{"2xx": 8, "grpc_error": 2},
			wantRate:      10,
		},
		{
			name:          "gRPC without a status falls back to the HTTP code",
			samples:       []istioOutcomeSample{{grpc("200", ""), "4"}, {grpc("503", ""), "1"}},
			wantErrorRate: 1,
			wantOutcomes:  map[string]float64{"2xx": 4, "5xx": 1},
			wantRate:      5,
		},
		{
			name:          "response_code 0 is no_response and an error",
			samples:       []istioOutcomeSample{{http1("200"), "3"}, {http1("0"), "1"}},
			wantErrorRate: 1,
			wantOutcomes:  map[string]float64{"2xx": 3, "no_response": 1},
			wantRate:      4,
		},
		{
			name: "several samples sum into one edge",
			samples: []istioOutcomeSample{
				{http1("200"), "1"}, {http1("201"), "2"}, {http1("301"), "0.5"},
				{http1("404"), "1"}, {http1("500"), "0.25"}, {http1("503"), "0.25"},
				{http1("0"), "0.5"},
			},
			wantErrorRate: 1,
			wantOutcomes:  map[string]float64{"2xx": 3, "3xx": 0.5, "4xx": 1, "5xx": 0.5, "no_response": 0.5},
			wantRate:      5.5,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			edge := singleIstioEdge(t, tt.samples)
			if edge.ErrorRate == nil {
				t.Fatalf("ErrorRate = nil, want %v", tt.wantErrorRate)
			}
			if *edge.ErrorRate != tt.wantErrorRate {
				t.Errorf("ErrorRate = %v, want %v", *edge.ErrorRate, tt.wantErrorRate)
			}
			if !maps.Equal(edge.Outcomes, tt.wantOutcomes) {
				t.Errorf("Outcomes = %v, want %v", edge.Outcomes, tt.wantOutcomes)
			}
			if edge.Rate != tt.wantRate {
				t.Errorf("Rate = %v, want %v", edge.Rate, tt.wantRate)
			}

			// A healthy edge must send errorRate 0; absent means "n/a".
			keys := flowJSONKeys(t, edge)
			for _, k := range []string{"errorRate", "outcomes"} {
				if _, ok := keys[k]; !ok {
					t.Errorf("Flow JSON lacks %q: %v", k, keys)
				}
			}
		})
	}
}

func TestBuildTopology_Istio_NoL7LabelsOmitsOutcomes(t *testing.T) {
	edge := singleIstioEdge(t, []istioOutcomeSample{
		{map[string]string{"__name__": "istio_requests_total", "request_protocol": "http"}, "3"},
	})
	assertNoOutcomes(t, edge)
}

func TestBuildTopology_Istio_TCPOmitsOutcomes(t *testing.T) {
	edge := singleIstioEdge(t, []istioOutcomeSample{
		{map[string]string{"request_protocol": "tcp", "response_flags": "-"}, "2048"},
	})
	assertNoOutcomes(t, edge)
}

func TestBuildTopology_Beyla_OmitsOutcomes(t *testing.T) {
	api := newFakeAPI(t, fullAttributeResult, http.StatusOK)

	graph, err := topology.BuildTopology(context.Background(), api, []string{"demo-backend"}, topology.ProtocolAll, topology.DefaultProtocolClasses(), topology.DefaultPortCardinality(), topology.SourceBeyla, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTopology: %v", err)
	}
	if len(graph.Edges) != 1 {
		t.Fatalf("want 1 edge, got %d: %+v", len(graph.Edges), graph.Edges)
	}
	assertNoOutcomes(t, graph.Edges[0])
}

func singleIstioEdge(t *testing.T, samples []istioOutcomeSample) topology.Flow {
	t.Helper()
	api := newFakeAPI(t, istioOutcomeResult(t, samples), http.StatusOK)
	graph, err := topology.BuildTopology(context.Background(), api, []string{topology.AllNamespaces}, topology.ProtocolAll, topology.DefaultProtocolClasses(), topology.DefaultPortCardinality(), topology.SourceIstio, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTopology: %v", err)
	}
	if len(graph.Edges) != 1 {
		t.Fatalf("want 1 edge, got %d: %+v", len(graph.Edges), graph.Edges)
	}
	return graph.Edges[0]
}

func assertNoOutcomes(t *testing.T, edge topology.Flow) {
	t.Helper()
	if edge.ErrorRate != nil || edge.Outcomes != nil {
		t.Errorf("ErrorRate = %v, Outcomes = %v; want both unset", edge.ErrorRate, edge.Outcomes)
	}
	keys := flowJSONKeys(t, edge)
	for _, k := range []string{"errorRate", "outcomes"} {
		if _, ok := keys[k]; ok {
			t.Errorf("Flow JSON has %q, want it omitted: %v", k, keys)
		}
	}
}

func flowJSONKeys(t *testing.T, edge topology.Flow) map[string]any {
	t.Helper()
	raw, err := json.Marshal(edge)
	if err != nil {
		t.Fatalf("marshalling Flow: %v", err)
	}
	var keys map[string]any
	if err := json.Unmarshal(raw, &keys); err != nil {
		t.Fatalf("unmarshalling Flow JSON: %v", err)
	}
	return keys
}

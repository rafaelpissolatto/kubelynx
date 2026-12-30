package api

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// fixturesDir holds the UI's fixture-mode responses (issue #125): one JSON
// file per scenario and endpoint, named <endpoint>[.<source>].json.
const fixturesDir = "../../web/fixtures"

// perSource lists the endpoints whose fixtures are one file per source,
// named <endpoint>.<source>.json; the rest are <endpoint>.json.
var perSource = map[string]bool{"topology": true, "timeseries": true}

// fixtureTypes maps a fixture file's endpoint to the Go type its handler
// encodes, so a fixture can't drift from what the backend sends.
var fixtureTypes = map[string]func() any{
	"topology":   func() any { return &topology.Graph{} },
	"sources":    func() any { return &sourcesResponse{} },
	"namespaces": func() any { return &namespacesResponse{} },
	"protocols":  func() any { return &protocolsResponse{} },
	"config":     func() any { return &configResponse{} },
	"me":         func() any { return &meResponse{} },
	"timeseries": func() any { return &topology.Timeseries{} },
}

// TestFixturesMatchTheAPI decodes every fixture into its endpoint's Go
// response type, re-encodes it, and compares the two as generic JSON: an
// unknown or misspelled field, a wrong type, or a missing required field
// all make them differ.
func TestFixturesMatchTheAPI(t *testing.T) {
	var files []string
	err := filepath.WalkDir(fixturesDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && strings.HasSuffix(path, ".json") {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walking %s: %v", fixturesDir, err)
	}
	if len(files) == 0 {
		t.Fatalf("no fixtures found under %s", fixturesDir)
	}

	for _, path := range files {
		rel, _ := filepath.Rel(fixturesDir, path)
		t.Run(rel, func(t *testing.T) {
			name := strings.TrimSuffix(filepath.Base(path), ".json")
			endpoint, source, hasSource := strings.Cut(name, ".")
			newValue, ok := fixtureTypes[endpoint]
			if !ok {
				t.Fatalf("no API endpoint named %q: fixture files are named <endpoint>[.<source>].json", endpoint)
			}
			switch {
			case perSource[endpoint] && !slices.Contains(topology.ValidSources, source):
				t.Fatalf("%s fixtures are named %s.<source>.json, with source one of %v; got %q", endpoint, endpoint, topology.ValidSources, name)
			case !perSource[endpoint] && hasSource:
				t.Fatalf("%s fixtures are named %s.json; got %q", endpoint, endpoint, name)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("reading: %v", err)
			}

			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.DisallowUnknownFields()
			value := newValue()
			if err := dec.Decode(value); err != nil {
				t.Fatalf("doesn't decode as %T: %v", value, err)
			}
			encoded, err := json.Marshal(value)
			if err != nil {
				t.Fatalf("re-encoding: %v", err)
			}

			var want, got any
			if err := json.Unmarshal(raw, &want); err != nil {
				t.Fatalf("parsing: %v", err)
			}
			if err := json.Unmarshal(encoded, &got); err != nil {
				t.Fatalf("parsing re-encoded: %v", err)
			}
			if !reflect.DeepEqual(want, got) {
				t.Errorf("fixture differs from what the backend would encode for %T (a missing field, or a value the Go type changes)\nfixture: %s\nbackend: %s", value, raw, encoded)
			}
			if ts, ok := value.(*topology.Timeseries); ok {
				if ts.Source != source {
					t.Errorf("source is %q, but the file is for %q", ts.Source, source)
				}
				// The backend sends range as time.Duration.String(), e.g. 15m0s.
				if d, err := time.ParseDuration(ts.Range); err != nil || d.String() != ts.Range {
					t.Errorf("range %q isn't what the backend sends: Go's duration format, e.g. 15m0s", ts.Range)
				}
			}
		})
	}
}

# CLUSTER_NAME is safe to override (only controls the kind cluster's own
# name). NAMESPACE is NOT safely overridable: dev/beyla/*.yaml hardcode
# `namespace: monitoring` directly, so overriding this would install
# Prometheus into one namespace while Beyla stays in another, breaking
# ServiceMonitor discovery.
CLUSTER_NAME ?= kubelynx-dev
NAMESPACE = monitoring
# IMAGE_REPO/IMAGE_TAG are safe to override (e.g. to test a registry image);
# KUBELYNX_NAMESPACE is too, as long as port-kubelynx uses the same value.
IMAGE_REPO ?= kubelynx
IMAGE_TAG ?= dev
IMAGE = $(IMAGE_REPO):$(IMAGE_TAG)
KUBELYNX_NAMESPACE ?= kubelynx
# Istio, ambient mode (base, istiod, cni, ztunnel charts). 1.31 supports
# Kubernetes 1.32-1.37. Same versions as the OpenObserve lab cluster.
ISTIO_VERSION ?= 1.31.4
# kube-prometheus-stack chart, pinned so the lab doesn't drift: 96.2.1 ships
# Prometheus v3.17.0 and Prometheus Operator v0.95.2. Bump it to upgrade
# Prometheus, rather than overriding the image tag, so the operator and the
# Prometheus version it supports move together.
KPS_VERSION ?= 96.2.1
# Waypoints are Gateway API Gateways, so the CRDs must exist before Istio.
GATEWAY_API_VERSION ?= v1.6.3

# Downloads (Istio charts, Gateway API CRDs) are cached here, outside git, and
# survive `make clean`. Istio's charts come from its docs' repo
# (blob.istio.io redirects here); dev/scripts/fetch-chart.sh downloads them
# with retries and checks them against the repo index's SHA-256.
DEV_CACHE        = dev/.cache
ISTIO_REPO       = https://istio-release.r2.istio.io/charts
ISTIO_CHARTS     = $(foreach c,base istiod cni ztunnel,$(DEV_CACHE)/charts/$(c)-$(ISTIO_VERSION).tgz)
GATEWAY_API_CRDS = $(DEV_CACHE)/gateway-api-$(GATEWAY_API_VERSION)-standard-install.yaml

# HTTPS gateway (dev/gateway/): NGINX Gateway Fabric serving *.localhost.
# NGF 2.8.0 pins Gateway API v1.6.3 (GATEWAY_API_VERSION above); bump both
# together. Host ports are baked in when kind creates the cluster: override
# them (e.g. 8080/8443) to run next to another lab that already holds
# 80/443, then `make clean setup`.
NGF_VERSION ?= 2.8.0
GATEWAY_HTTP_PORT ?= 80
GATEWAY_HTTPS_PORT ?= 443
# Server cert lives in CERT_DIR (gitignored, kept across `make clean`). Its
# CA defaults to the same folder; set CA_DIR to reuse a CA you already
# trust, e.g. CA_DIR=$$HOME/local/k8s/openobserve/gateway/certs.
CERT_DIR ?= dev/gateway/certs
CA_DIR ?= $(CERT_DIR)
CA_NAME = kubelynx-dev-local-ca
HTTPS_SUFFIX = $(if $(filter 443,$(GATEWAY_HTTPS_PORT)),,:$(GATEWAY_HTTPS_PORT))

.PHONY: preflight cluster deploy-prometheus deploy-beyla demo-traffic setup test \
        deploy-gateway-api deploy-istio demo-mesh mesh-fault istio-charts \
        certs deploy-gateway trust-ca-windows trust-ca-wsl trust-ca-macos \
        port-prometheus port-grafana grafana-password logs-beyla clean all \
        image kind-load deploy-kubelynx port-kubelynx deploy-login-proxy port-login-proxy \
        test-login-proxy remove-login-proxy deploy-oidc port-oidc remove-oidc lint-chart chart-docs check-chart-docs \
        scan scan-tools scan-suppressions scan-govulncheck scan-deps scan-gosec \
        scan-sast scan-secrets scan-image lint-workflows

all: setup

# --- Cluster ---
# Checks the Docker host has the memory and inotify limits the lab needs
# (see dev/scripts/preflight.sh). SKIP_PREFLIGHT=1 skips it.
preflight:
	./dev/scripts/preflight.sh

cluster: preflight
	@if kind get clusters 2>/dev/null | grep -q "^$(CLUSTER_NAME)$$"; then \
		echo "Cluster '$(CLUSTER_NAME)' already exists, skipping creation."; \
	else \
		mkdir -p $(DEV_CACHE); \
		sed -e 's|@HTTP_PORT@|$(GATEWAY_HTTP_PORT)|' -e 's|@HTTPS_PORT@|$(GATEWAY_HTTPS_PORT)|' \
			dev/kind/kind-config.yaml > $(DEV_CACHE)/kind-config.yaml; \
		kind create cluster --name $(CLUSTER_NAME) --config $(DEV_CACHE)/kind-config.yaml; \
	fi

# --- Prometheus (kube-prometheus-stack, Beyla-discoverable) ---
# Also Grafana, node-exporter and kube-state-metrics, for dotdc's Kubernetes
# dashboards (see dev/prometheus/values.yaml).
deploy-prometheus:
	helm repo add prometheus-community https://prometheus-community.github.io/helm-charts --force-update
	helm repo update
	kubectl create namespace $(NAMESPACE) --dry-run=client -o yaml | kubectl apply -f -
	helm upgrade --install prometheus prometheus-community/kube-prometheus-stack \
		--version $(KPS_VERSION) \
		--namespace $(NAMESPACE) \
		--values dev/prometheus/values.yaml \
		--wait --timeout 5m

# --- Beyla (eBPF network telemetry source) ---
deploy-beyla:
	kubectl create namespace $(NAMESPACE) --dry-run=client -o yaml | kubectl apply -f -
	kubectl apply -f dev/beyla/00-rbac.yaml
	kubectl apply -f dev/beyla/10-configmap.yaml
	kubectl apply -f dev/beyla/20-daemonset.yaml
	kubectl apply -f dev/beyla/30-service-servicemonitor.yaml
	kubectl rollout status ds/beyla -n $(NAMESPACE) --timeout=180s

# --- Demo traffic (two-namespace client/server) ---
demo-traffic:
	kubectl apply -f dev/beyla/40-demo-traffic.yaml
	kubectl wait --for=condition=available deployment/backend -n demo-backend --timeout=120s
	kubectl wait --for=condition=available deployment/frontend -n demo-frontend --timeout=120s

# --- Istio, ambient mode (https://istio.io/latest/docs/ambient/install/helm/) ---
# `make istio-charts` pre-downloads everything (e.g. before going offline).
istio-charts: $(ISTIO_CHARTS) $(GATEWAY_API_CRDS)

$(DEV_CACHE)/charts/%-$(ISTIO_VERSION).tgz:
	CHART_DIR=$(DEV_CACHE)/charts ./dev/scripts/fetch-chart.sh $(ISTIO_REPO) $* $(ISTIO_VERSION)

$(GATEWAY_API_CRDS):
	@mkdir -p $(DEV_CACHE)
	curl -sSfL --retry 6 --retry-all-errors --retry-delay 3 --connect-timeout 20 --max-time 300 \
		-o $@.tmp https://github.com/kubernetes-sigs/gateway-api/releases/download/$(GATEWAY_API_VERSION)/standard-install.yaml
	mv $@.tmp $@

# Server-side: the CRDs exceed the 256KB annotation limit of client-side apply.
deploy-gateway-api: $(GATEWAY_API_CRDS)
	kubectl apply --server-side -f $(GATEWAY_API_CRDS)

# Order as in Istio's docs: base (CRDs), istiod, CNI agent, ztunnel. Then the
# PodMonitor that gets ztunnel's and the waypoints' metrics into Prometheus
# (needs the Prometheus Operator CRDs from deploy-prometheus).
deploy-istio: deploy-gateway-api $(ISTIO_CHARTS)
	helm upgrade --install istio-base $(DEV_CACHE)/charts/base-$(ISTIO_VERSION).tgz \
		--namespace istio-system --create-namespace --wait
	helm upgrade --install istiod $(DEV_CACHE)/charts/istiod-$(ISTIO_VERSION).tgz \
		--namespace istio-system --set profile=ambient \
		--values dev/istio/istiod-values.yaml --wait --timeout 5m
	helm upgrade --install istio-cni $(DEV_CACHE)/charts/cni-$(ISTIO_VERSION).tgz \
		--namespace istio-system --set profile=ambient \
		--values dev/istio/cni-values.yaml --wait --timeout 5m
	helm upgrade --install ztunnel $(DEV_CACHE)/charts/ztunnel-$(ISTIO_VERSION).tgz \
		--namespace istio-system \
		--values dev/istio/ztunnel-values.yaml --wait --timeout 5m
	kubectl apply -f dev/istio/podmonitor.yaml

# The demo's Istio ambient copy: dev/beyla/40-demo-traffic.yaml rewritten by
# dev/istio/mesh.sed (mesh-* namespaces enrolled in the mesh), plus the
# waypoint in dev/istio/mesh.yaml.
demo-mesh:
	sed -f dev/istio/mesh.sed dev/beyla/40-demo-traffic.yaml | kubectl apply -f -
	kubectl apply -f dev/istio/mesh.yaml
	kubectl wait --for=condition=Programmed gateway/waypoint -n mesh-backend --timeout=300s
	kubectl wait --for=condition=available deployment/backend -n mesh-backend --timeout=300s
	kubectl wait --for=condition=available deployment/frontend -n mesh-frontend --timeout=300s

# Smoke test: toggles a backend fault. While it is on, the backend Service
# targets port 81, where nginx doesn't listen: the waypoint picks a backend
# pod, fails to connect and answers 503 (response_flags="UC"), with
# destination_workload still resolved, so the frontend -> backend edge counts
# 5xx errors. Run again (or `make demo-mesh`) to restore port 80.
mesh-fault:
	@if [ "$$(kubectl get svc backend -n mesh-backend -o jsonpath='{.spec.ports[0].targetPort}')" = 81 ]; then \
		kubectl patch svc backend -n mesh-backend --type=json \
			-p='[{"op":"replace","path":"/spec/ports/0/targetPort","value":80}]' && echo "mesh-fault: OFF"; \
	else \
		kubectl patch svc backend -n mesh-backend --type=json \
			-p='[{"op":"replace","path":"/spec/ports/0/targetPort","value":81}]' && \
		echo "mesh-fault: ON (mesh-frontend -> mesh-backend returns 503)"; \
	fi

# --- HTTPS gateway (NGINX Gateway Fabric; host ports -> NodePort 30080/30443 via kind) ---
# Local CA + *.localhost server cert (dev/scripts/gen-certs.sh).
certs:
	CERT_DIR=$(CERT_DIR) CA_DIR=$(CA_DIR) ./dev/scripts/gen-certs.sh

# After demo-mesh and deploy-prometheus: the routes live in their namespaces.
# Gateway API CRDs come from deploy-gateway-api (shared with Istio).
deploy-gateway: certs deploy-gateway-api
	helm upgrade --install ngf oci://ghcr.io/nginx/charts/nginx-gateway-fabric --version $(NGF_VERSION) \
		--namespace nginx-gateway --create-namespace \
		--values dev/gateway/ngf-values.yaml \
		--wait --timeout 5m
	kubectl -n nginx-gateway create secret tls localhost-tls \
		--cert=$(CERT_DIR)/tls.crt --key=$(CERT_DIR)/tls.key \
		--dry-run=client -o yaml | kubectl apply -f -
	sed 's|@HTTPS_PORT@|$(GATEWAY_HTTPS_PORT)|' dev/gateway/gateway.yaml | kubectl apply -f -
	kubectl wait --for=condition=Programmed gateway/gateway -n nginx-gateway --timeout=180s
	@# Programmed is set before the per-Gateway NGINX pod (gateway-nginx) is up.
	kubectl rollout status deployment/gateway-nginx -n nginx-gateway --timeout=180s

# Adds the CA to your Windows user's Trusted Root store, so Edge/Chrome (and
# Firefox, which reads Windows roots by default) accept the gateway cert.
# Windows shows a confirmation dialog. Undo with certmgr.msc (Trusted Root
# Certification Authorities > "KubeLynx dev local CA").
trust-ca-windows: certs
	powershell.exe -NoProfile -Command "Import-Certificate -FilePath '$$(wslpath -w $(CERT_DIR)/ca.crt)' -CertStoreLocation Cert:\\CurrentUser\\Root | Format-List Subject,Thumbprint"

# Adds the CA to WSL's system store (curl, Go, Python, ... ; asks for sudo)
# and, when certutil (libnss3-tools) is installed, to the NSS database that
# Linux Chrome/Chromium read. Undo: sudo rm
# /usr/local/share/ca-certificates/$(CA_NAME).crt && sudo update-ca-certificates
# --fresh; certutil -D -d sql:$$HOME/.pki/nssdb -n $(CA_NAME).
trust-ca-wsl: certs
	sudo cp $(CERT_DIR)/ca.crt /usr/local/share/ca-certificates/$(CA_NAME).crt
	sudo update-ca-certificates
	@if command -v certutil >/dev/null; then \
		mkdir -p $$HOME/.pki/nssdb; \
		[ -f $$HOME/.pki/nssdb/cert9.db ] || certutil -N -d sql:$$HOME/.pki/nssdb --empty-password; \
		certutil -A -d sql:$$HOME/.pki/nssdb -t "C,," -n $(CA_NAME) -i $(CERT_DIR)/ca.crt; \
		echo "Added to NSS ($$HOME/.pki/nssdb) for Linux Chrome/Chromium."; \
	else \
		echo "certutil not found: skipped Linux browsers' NSS store (sudo apt install libnss3-tools)."; \
	fi

# Adds the CA to your login keychain, trusted for SSL only, so Safari,
# Chrome, Edge, macOS curl and Go accept the gateway cert. No sudo: macOS
# asks for your password to change the trust settings. Undo: security
# remove-trusted-cert $(CERT_DIR)/ca.crt && security delete-certificate -c
# "KubeLynx dev local CA" $$HOME/Library/Keychains/login.keychain-db.
trust-ca-macos: certs
	security add-trusted-cert -r trustRoot -p ssl \
		-k $$HOME/Library/Keychains/login.keychain-db $(CERT_DIR)/ca.crt
	@echo "Trusted \"KubeLynx dev local CA\" for SSL in your login keychain."

# --- Full setup ---
setup: cluster deploy-prometheus deploy-beyla demo-traffic deploy-istio demo-mesh deploy-gateway
	@echo ""
	@echo "Setup complete."
	@echo "Prometheus: https://prometheus.localhost$(HTTPS_SUFFIX)  (or make port-prometheus)"
	@echo "Grafana:    https://grafana.localhost$(HTTPS_SUFFIX)  (or make port-grafana; Dashboards > Kubernetes)"
	@echo "KubeLynx:   https://kubelynx.localhost$(HTTPS_SUFFIX)  after make deploy-kubelynx"
	@echo "Demo:       https://demo.localhost$(HTTPS_SUFFIX) (plain, Beyla only), https://mesh.localhost$(HTTPS_SUFFIX) (Istio ambient + waypoint)"
	@echo "Trust CA:   make trust-ca-macos (macOS), make trust-ca-windows (Windows browsers), make trust-ca-wsl (WSL)"
	@echo "Validate:   make test"

# --- KubeLynx (single image + Helm chart) ---
image:
	docker build -t $(IMAGE) .

kind-load:
	kind load docker-image $(IMAGE) --name $(CLUSTER_NAME)

# Installs the locally built image; pullPolicy=Never so kind never tries to
# fetch kubelynx:dev from a registry. The tag never changes between rebuilds,
# so the rollout restart is what makes a redeploy pick up the new image.
deploy-kubelynx: image kind-load
	helm upgrade --install kubelynx charts/kubelynx \
		--namespace $(KUBELYNX_NAMESPACE) --create-namespace \
		--set image.repository=$(IMAGE_REPO) \
		--set image.tag=$(IMAGE_TAG) \
		--set image.pullPolicy=Never \
		--wait --timeout 2m
	kubectl rollout restart deployment/kubelynx -n $(KUBELYNX_NAMESPACE)
	kubectl rollout status deployment/kubelynx -n $(KUBELYNX_NAMESPACE) --timeout=2m
	@# https://kubelynx.localhost, when the gateway (make deploy-gateway) is up.
	@if kubectl get gateway/gateway -n nginx-gateway >/dev/null 2>&1; then \
		kubectl apply -n $(KUBELYNX_NAMESPACE) -f dev/gateway/kubelynx-route.yaml; \
		echo "KubeLynx: https://kubelynx.localhost$(HTTPS_SUFFIX)"; \
	fi

port-kubelynx:
	kubectl port-forward -n $(KUBELYNX_NAMESPACE) svc/kubelynx 8080:80

# --- Sign-in through a login proxy (dev/login-proxy/) ---
# Puts Dex and oauth2-proxy in front of the KubeLynx that deploy-kubelynx
# installed, with sign-in and access rules on. Browsers reach both on
# localhost, through port-login-proxy.
OAUTH2_PROXY_VERSION ?= v7.15.6
DEX_VERSION ?= v2.46.0

deploy-login-proxy:
	sed 's|@DEX_VERSION@|$(DEX_VERSION)|' dev/login-proxy/dex.yaml | kubectl apply -f -
	kubectl create configmap dex-branding -n login-proxy --dry-run=client -o yaml \
		--from-file=dev/login-proxy/logo.svg --from-file=favicon.png=web/public/icon-192.png | kubectl apply -f -
	@kubectl get secret oauth2-proxy -n login-proxy >/dev/null 2>&1 || \
		kubectl create secret generic oauth2-proxy -n login-proxy \
			--from-literal=client-secret=$$(openssl rand -hex 16) \
			--from-literal=cookie-secret=$$(openssl rand -hex 16)
	sed -e 's|@OAUTH2_PROXY_VERSION@|$(OAUTH2_PROXY_VERSION)|' -e 's|@KUBELYNX_NAMESPACE@|$(KUBELYNX_NAMESPACE)|' \
		dev/login-proxy/oauth2-proxy.yaml | kubectl apply -f -
	kubectl apply -n $(KUBELYNX_NAMESPACE) -f dev/login-proxy/network-policy.yaml
	helm upgrade kubelynx charts/kubelynx --namespace $(KUBELYNX_NAMESPACE) --reset-then-reuse-values \
		--values dev/login-proxy/kubelynx-values.yaml --wait --timeout 2m
	kubectl wait --for=condition=available deployment --all -n login-proxy --timeout=2m
	@echo "Run make port-login-proxy, then open http://localhost:4180 (users in dev/login-proxy/dex.yaml, password: password)"

port-login-proxy:
	@trap 'kill 0' EXIT; \
	kubectl port-forward -n login-proxy svc/dex 5556:5556 & \
	kubectl port-forward -n login-proxy svc/oauth2-proxy 4180:4180 & \
	wait

# Fails if a pod other than oauth2-proxy gets an answer from KubeLynx, which
# means the cluster's network plugin doesn't enforce NetworkPolicies. The
# probe first reaches Dex, so that a pod with no network can't pass.
test-login-proxy:
	@kubectl delete pod policy-probe -n login-proxy --ignore-not-found >/dev/null
	@kubectl run policy-probe -n login-proxy --rm -i --quiet --restart=Never --image=curlimages/curl:8.17.0 --command -- sh -c '\
		curl -sf -m 10 -o /dev/null http://dex.login-proxy.svc:5556/dex/healthz || { echo "FAIL: the probe pod has no network"; exit 1; }; \
		code=$$(curl -s -m 5 -o /dev/null -w "%{http_code}" http://kubelynx.$(KUBELYNX_NAMESPACE).svc/healthz); \
		if [ "$$code" = 000 ]; then echo "PASS: only oauth2-proxy reaches KubeLynx"; \
		else echo "FAIL: another pod reached KubeLynx (HTTP $$code), so it could claim to be an admin"; exit 1; fi'

# KubeLynx goes back to no sign-in.
remove-login-proxy:
	kubectl delete namespace login-proxy --ignore-not-found
	kubectl delete -n $(KUBELYNX_NAMESPACE) -f dev/login-proxy/network-policy.yaml --ignore-not-found
	helm upgrade kubelynx charts/kubelynx --namespace $(KUBELYNX_NAMESPACE) --reuse-values \
		--set auth.mode=none --set auth.access.enabled=false --wait --timeout 2m

# --- KubeLynx's own sign-in (dev/oidc/) ---
# Adds Dex next to the KubeLynx that deploy-kubelynx installed and has
# KubeLynx sign users in with it, under the login proxy lab's access rules.
deploy-oidc:
	@kubectl get secret kubelynx-oidc -n $(KUBELYNX_NAMESPACE) >/dev/null 2>&1 || \
		kubectl create secret generic kubelynx-oidc -n $(KUBELYNX_NAMESPACE) \
			--from-literal=client-secret=$$(openssl rand -hex 16)
	kubectl create configmap dex-branding -n $(KUBELYNX_NAMESPACE) --dry-run=client -o yaml \
		--from-file=dev/login-proxy/logo.svg --from-file=favicon.png=web/public/icon-192.png | \
		kubectl apply -n $(KUBELYNX_NAMESPACE) -f -
	sed 's|@DEX_VERSION@|$(DEX_VERSION)|' dev/oidc/dex.yaml | kubectl apply -n $(KUBELYNX_NAMESPACE) -f -
	kubectl wait --for=condition=available deployment/dex -n $(KUBELYNX_NAMESPACE) --timeout=2m
	helm upgrade kubelynx charts/kubelynx --namespace $(KUBELYNX_NAMESPACE) --reset-then-reuse-values \
		--values dev/login-proxy/kubelynx-values.yaml --values dev/oidc/kubelynx-values.yaml --wait --timeout 2m
	@echo "Run make port-oidc, then open http://localhost:8080 (users in dev/oidc/dex.yaml, password: password)"

port-oidc:
	@trap 'kill 0' EXIT; \
	kubectl port-forward -n $(KUBELYNX_NAMESPACE) deployment/dex 5556:5556 & \
	kubectl port-forward -n $(KUBELYNX_NAMESPACE) svc/kubelynx 8080:80 & \
	wait

# KubeLynx goes back to no sign-in.
remove-oidc:
	helm upgrade kubelynx charts/kubelynx --namespace $(KUBELYNX_NAMESPACE) --reuse-values \
		--set auth.mode=none --set auth.access.enabled=false --wait --timeout 2m
	kubectl delete -n $(KUBELYNX_NAMESPACE) -f dev/oidc/dex.yaml --ignore-not-found
	kubectl delete -n $(KUBELYNX_NAMESPACE) configmap/dex-branding secret/kubelynx-oidc --ignore-not-found

lint-chart:
	@# A checkout's chart needs image.tag (see kubelynx.image); any tag lints.
	helm lint charts/kubelynx --set image.tag=lint
	./dev/scripts/check-chart.sh

# Chart values reference (charts/kubelynx/README.md), generated by helm-docs
# from the "# --" comments in values.yaml and README.md.gotmpl. helm-docs is
# pinned and installed into .bin/ with go install.
HELM_DOCS_VERSION ?= v1.15.1
HELM_DOCS := $(CURDIR)/.bin/helm-docs-$(HELM_DOCS_VERSION)

$(HELM_DOCS):
	@mkdir -p $(dir $@)
	GOBIN=$(dir $@) go install github.com/norwoodj/helm-docs/cmd/helm-docs@$(HELM_DOCS_VERSION)
	mv $(dir $@)helm-docs $@

chart-docs: $(HELM_DOCS)
	$(HELM_DOCS) --chart-search-root charts --template-files README.md.gotmpl

# CI: fails when values.yaml changed without regenerating the chart README.
check-chart-docs: chart-docs
	@test -z "$$(git status --porcelain -- charts/kubelynx/README.md)" || \
		(echo "charts/kubelynx/README.md is out of date or uncommitted: run make chart-docs and commit it"; exit 1)

# --- Security scanning (docs/contributing/security-scanning.md) ---
# CI runs these same targets, so a local run matches the gate. Scanners are
# pinned in scripts/security/install-tools.sh and installed into .bin/scan;
# reports (SARIF/JSON) land in scan-reports/.
SCAN_BIN := $(CURDIR)/.bin/scan
SCAN_OUT ?= scan-reports
SCAN_INSTALL = @BIN_DIR=$(SCAN_BIN) scripts/security/install-tools.sh
# Image to scan; SCAN_PLATFORM picks one platform of a multi-arch registry ref.
SCAN_IMAGE ?= $(IMAGE)
SCAN_PLATFORM ?=
# git log range for scan-secrets, e.g. origin/main..HEAD; empty = full history.
GITLEAKS_LOG_OPTS ?=
SEMGREP_IMAGE := semgrep/semgrep:1.182.0@sha256:4a34048c04fef049f71665047f074cffb00cc3d89482f965a5cd151d589237af
SEMGREP_CONFIGS := --config p/golang --config p/typescript --config p/javascript --config p/react --config p/dockerfile
TRIVY_FLAGS = --quiet --scanners vuln --ignorefile .trivyignore.yaml $(if $(SCAN_PLATFORM),--platform $(SCAN_PLATFORM))

# Everything except the image, which needs `make image` first.
scan: scan-suppressions scan-govulncheck scan-deps scan-gosec scan-sast scan-secrets

scan-tools:
	$(SCAN_INSTALL)

scan-suppressions:
	python3 scripts/security/check-suppressions.py

# Fails on vulnerabilities reachable from kubelynx's own call graph.
scan-govulncheck:
	$(SCAN_INSTALL) govulncheck >/dev/null
	@mkdir -p $(SCAN_OUT)
	$(SCAN_BIN)/govulncheck -format sarif ./... > $(SCAN_OUT)/govulncheck.sarif
	$(SCAN_BIN)/govulncheck ./...

# Fails on HIGH/CRITICAL fixable vulns in web/package-lock.json and go.mod.
scan-deps:
	$(SCAN_INSTALL) osv-scanner >/dev/null
	PATH="$(SCAN_BIN):$$PATH" scripts/security/osv-gate.sh $(SCAN_OUT)

scan-gosec:
	$(SCAN_INSTALL) gosec >/dev/null
	@mkdir -p $(SCAN_OUT)
	$(SCAN_BIN)/gosec -fmt sarif -out $(SCAN_OUT)/gosec.sarif -stdout -verbose text ./...

# SAST for Go, TypeScript/React and the Dockerfile. Unlike CodeQL it runs
# without GHAS; see docs/contributing/security-scanning.md.
scan-sast:
	@mkdir -p $(SCAN_OUT)
	docker run --rm --user "$$(id -u):$$(id -g)" -e HOME=/tmp -e SEMGREP_SEND_METRICS=off \
		-v "$(CURDIR):/src" -w /src $(SEMGREP_IMAGE) \
		semgrep scan --metrics=off --error $(SEMGREP_CONFIGS) --sarif-output=$(SCAN_OUT)/semgrep.sarif

scan-secrets:
	$(SCAN_INSTALL) gitleaks >/dev/null
	@mkdir -p $(SCAN_OUT)
	$(SCAN_BIN)/gitleaks git --no-banner --redact --config .gitleaks.toml \
		--report-format sarif --report-path $(SCAN_OUT)/gitleaks.sarif \
		$(if $(GITLEAKS_LOG_OPTS),--log-opts="$(GITLEAKS_LOG_OPTS)") .

# Full report to SARIF, then the gate: HIGH/CRITICAL with a fix available.
scan-image:
	$(SCAN_INSTALL) trivy >/dev/null
	@mkdir -p $(SCAN_OUT)
	$(SCAN_BIN)/trivy image $(TRIVY_FLAGS) --format sarif --output $(SCAN_OUT)/trivy-image.sarif $(SCAN_IMAGE)
	$(SCAN_BIN)/trivy image $(TRIVY_FLAGS) --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 $(SCAN_IMAGE)

lint-workflows:
	$(SCAN_INSTALL) actionlint >/dev/null
	$(SCAN_BIN)/actionlint

# --- Validation ---
test:
	NAMESPACE=$(NAMESPACE) CA_CERT=$(CERT_DIR)/ca.crt GATEWAY_HTTP_PORT=$(GATEWAY_HTTP_PORT) \
		GATEWAY_HTTPS_PORT=$(GATEWAY_HTTPS_PORT) KUBELYNX_NAMESPACE=$(KUBELYNX_NAMESPACE) ./dev/scripts/validate.sh

# --- Utilities ---
port-prometheus:
	kubectl port-forward -n $(NAMESPACE) svc/prometheus-kube-prometheus-prometheus 9090:9090

port-grafana:
	kubectl port-forward -n $(NAMESPACE) svc/prometheus-grafana 3000:80

# Anonymous visitors can only view; this is the admin login (user: admin).
grafana-password:
	@kubectl get secret -n $(NAMESPACE) prometheus-grafana -o jsonpath='{.data.admin-password}' | base64 -d; echo

logs-beyla:
	kubectl logs -n $(NAMESPACE) -l app.kubernetes.io/name=beyla -f

# --- Cleanup ---
clean:
	kind delete cluster --name $(CLUSTER_NAME)

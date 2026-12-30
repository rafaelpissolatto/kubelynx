package access

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

const testRules = `{
  "admins": {"groups": ["platform-team"], "users": ["root@example.com"]},
  "teams": [
    {"name": "payments", "groups": ["payments-devs"], "users": ["contractor@example.com"], "namespaces": ["payments", "payments-*"]},
    {"name": "orders", "groups": ["orders-devs"], "namespaces": ["orders"]}
  ],
  "defaultNamespaces": ["demo"]
}`

func mustParse(t *testing.T, data string) *Rules {
	t.Helper()
	rules, err := parseRules([]byte(data))
	if err != nil {
		t.Fatalf("parseRules: %v", err)
	}
	return rules
}

func TestResolve(t *testing.T) {
	rules := mustParse(t, testRules)
	for _, tc := range []struct {
		name            string
		user            User
		teams           []string
		limited         bool
		allowed, denied []string
	}{
		{"admin by group", User{Name: "ana", Groups: []string{"x", "platform-team"}}, nil, false, []string{"payments", "anything"}, nil},
		{"admin by name", User{Name: "root@example.com"}, nil, false, []string{"anything"}, nil},
		{"admin who is also in a team", User{Name: "ana", Groups: []string{"orders-devs", "platform-team"}}, []string{"orders"}, false, []string{"anything"}, nil},
		{"team by group", User{Name: "bo", Groups: []string{"payments-devs"}}, []string{"payments"}, true,
			[]string{"payments", "payments-eu"}, []string{"orders", "demo", "xpayments-eu", "paymentsx", "all", ""}},
		{"team by name", User{Name: "contractor@example.com"}, []string{"payments"}, true, []string{"payments"}, []string{"orders"}},
		{"two teams combine", User{Name: "cy", Groups: []string{"orders-devs", "payments-devs"}}, []string{"payments", "orders"}, true,
			[]string{"payments", "payments-eu", "orders"}, []string{"demo"}},
		{"team by email", User{Name: "7f3a", Email: "contractor@example.com"}, []string{"payments"}, true, []string{"payments"}, []string{"orders"}},
		{"an email isn't a group's name", User{Name: "7f3a", Email: "platform-team"}, nil, true, nil, []string{"payments"}},
		{"no team gets the defaults", User{Name: "di", Groups: []string{"other"}}, nil, true, []string{"demo"}, []string{"payments", "orders"}},
		{"a group's name isn't a user's", User{Name: "platform-team"}, nil, true, nil, []string{"payments"}},
		{"a user's name isn't a group's", User{Name: "eve", Groups: []string{"root@example.com"}}, nil, true, nil, []string{"payments"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scope, teams := rules.resolve(tc.user)
			if !slices.Equal(teams, tc.teams) {
				t.Errorf("teams = %v, want %v", teams, tc.teams)
			}
			if scope.Limited() != tc.limited {
				t.Errorf("Limited() = %v, want %v", scope.Limited(), tc.limited)
			}
			for _, ns := range tc.allowed {
				if !scope.Allows(ns) {
					t.Errorf("%q should be allowed", ns)
				}
			}
			for _, ns := range tc.denied {
				if scope.Allows(ns) {
					t.Errorf("%q should be denied", ns)
				}
			}
		})
	}
}

func TestScopeEmpty(t *testing.T) {
	for name, scope := range map[string]topology.Scope{
		"full":        topology.FullScope(),
		"names only":  topology.LimitedScope([]string{"a"}, nil, false),
		"prefix only": topology.LimitedScope(nil, []string{"a-"}, false),
	} {
		if scope.Empty() {
			t.Errorf("%s: Empty() = true, want false", name)
		}
	}
}

func TestResolve_PrefixAlone(t *testing.T) {
	scope, _ := mustParse(t, `{"teams":[{"name":"a","users":["u"],"namespaces":["payments-*"]}]}`).resolve(User{Name: "u"})
	for ns, want := range map[string]bool{"payments-eu": true, "payments": false, "xpayments-eu": false} {
		if got := scope.Allows(ns); got != want {
			t.Errorf("payments-* allows %q = %v, want %v", ns, got, want)
		}
	}
}

func TestResolve_DeniesByDefault(t *testing.T) {
	rules := mustParse(t, `{}`)
	if rules.OtherNamespaces != OthersMask {
		t.Errorf("OtherNamespaces = %q, want %q", rules.OtherNamespaces, OthersMask)
	}
	if scope, _ := rules.resolve(User{Name: "u"}); !scope.Limited() || !scope.Empty() || scope.Allows("default") {
		t.Error("empty rules must show nothing")
	}
}

func TestParseRules_Rejects(t *testing.T) {
	team := func(fields string) string { return `{"teams":[{"name":"a",` + fields + `}]}` }
	for name, tc := range map[string]struct{ data, want string }{
		"empty file":           {``, "EOF"},
		"null":                 {`null`, "JSON object"},
		"trailing content":     {`{} {}`, "after the JSON object"},
		"unknown key":          {`{"admin":{}}`, "unknown field"},
		"unknown team key":     {team(`"users":["u"],"namespace":["x"]`), "unknown field"},
		"bad otherNamespaces":  {`{"otherNamespaces":"hide"}`, "otherNamespaces"},
		"team without a name":  {`{"teams":[{"users":["u"],"namespaces":["x"]}]}`, "no name"},
		"team twice":           {`{"teams":[{"name":"a","users":["u"],"namespaces":["x"]},{"name":"a","users":["u"],"namespaces":["y"]}]}`, "listed twice"},
		"team without members": {team(`"namespaces":["x"]`), "no groups or users"},
		"team sees nothing":    {team(`"users":["u"]`), "no namespaces"},
		"empty group":          {team(`"groups":[""],"namespaces":["x"]`), "empty name"},
		"empty admin":          {`{"admins":{"users":[""]}}`, "empty name"},
		"star alone":           {team(`"users":["u"],"namespaces":["*"]`), "admins"},
		"star in the middle":   {team(`"users":["u"],"namespaces":["a*b"]`), "prefix ending"},
		"regex":                {team(`"users":["u"],"namespaces":["a.*"]`), "prefix ending"},
		"empty namespace":      {team(`"users":["u"],"namespaces":[""]`), "prefix ending"},
		"uppercase":            {`{"defaultNamespaces":["Demo"]}`, "defaultNamespaces"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := parseRules([]byte(tc.data)); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("err = %v, want one containing %q", err, tc.want)
			}
		})
	}
}

func TestLoadRules(t *testing.T) {
	if rules, err := LoadRules(""); rules != nil || err != nil {
		t.Errorf("no path = %v, %v; want rules off", rules, err)
	}
	path := filepath.Join(t.TempDir(), "rules.json")
	if _, err := LoadRules(path); err == nil {
		t.Error("a missing file must be an error")
	}
	if err := os.WriteFile(path, []byte(testRules), 0o600); err != nil {
		t.Fatal(err)
	}
	if rules, err := LoadRules(path); err != nil || len(rules.Teams) != 2 {
		t.Errorf("LoadRules = %+v, %v", rules, err)
	}
}

func TestNewGate_RefusesToStart(t *testing.T) {
	if _, err := NewGate(ModeNone, nil, nil); err != nil {
		t.Errorf("the default must start: %v", err)
	}
	if _, err := NewGate(ModeNone, nil, &Rules{}); err == nil {
		t.Error("rules without a sign-in mode must be refused")
	}
	if _, err := NewGate("oidc", nil, nil); err == nil {
		t.Error("a mode without an authenticator must be refused")
	}
}

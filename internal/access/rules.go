// Package access decides which namespaces a request may see (ADR 0007): the
// rules that give Teams and Admins their namespaces, and the gate in front of
// /api/ that applies them. Both sign-in and access rules are off by default.
package access

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// Values otherNamespaces takes: what a Team sees at the far end of a Flow
// that leaves its namespaces.
const (
	OthersMask = "mask"
	OthersShow = "show"
)

// Members lists who a rule applies to: a user matches by
// name, by email or by any group.
type Members struct {
	Groups []string `json:"groups"`
	Users  []string `json:"users"`
}

func (m Members) match(u User) bool {
	return slices.Contains(m.Users, u.Name) ||
		(u.Email != "" && slices.Contains(m.Users, u.Email)) ||
		slices.ContainsFunc(u.Groups, func(g string) bool { return slices.Contains(m.Groups, g) })
}

func (m Members) validate() error {
	if slices.Contains(m.Groups, "") || slices.Contains(m.Users, "") {
		return errors.New("groups and users can't contain an empty name")
	}
	return nil
}

// Team gives its members a set of namespaces to see.
type Team struct {
	Name string `json:"name"`
	Members
	// Namespaces holds exact names, or prefixes ending in "*".
	Namespaces []string `json:"namespaces"`
}

// Rules are the access rules, read from the file -access-rules-file names.
type Rules struct {
	Admins Members `json:"admins"`
	Teams  []Team  `json:"teams"`
	// DefaultNamespaces is what a signed-in user in no Team sees.
	DefaultNamespaces []string `json:"defaultNamespaces"`
	OtherNamespaces   string   `json:"otherNamespaces"`
}

// LoadRules reads the rules from the JSON file at path. An empty path means
// access rules are off, and returns nil. Anything unexpected in the file is an
// error: a typo that was ignored could show a Team too much.
func LoadRules(path string) (*Rules, error) {
	if path == "" {
		return nil, nil
	}
	// Path comes from an operator-set CLI flag, not from a request.
	data, err := os.ReadFile(path) // #nosec G304 -- operator-supplied config file path
	if err != nil {
		return nil, fmt.Errorf("reading access rules file %s: %w", path, err)
	}
	rules, err := parseRules(data)
	if err != nil {
		return nil, fmt.Errorf("access rules file %s: %w", path, err)
	}
	return rules, nil
}

func parseRules(data []byte) (*Rules, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	// A pointer, so that a file holding just "null" isn't taken for rules.
	var rules *Rules
	if err := dec.Decode(&rules); err != nil {
		return nil, err
	}
	if rules == nil {
		return nil, errors.New("must hold a JSON object")
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("unexpected content after the JSON object")
	}
	if rules.OtherNamespaces == "" {
		rules.OtherNamespaces = OthersMask
	}
	if err := rules.validate(); err != nil {
		return nil, err
	}
	return rules, nil
}

func (r *Rules) validate() error {
	if r.OtherNamespaces != OthersMask && r.OtherNamespaces != OthersShow {
		return fmt.Errorf("otherNamespaces must be %q or %q, got %q", OthersMask, OthersShow, r.OtherNamespaces)
	}
	if err := r.Admins.validate(); err != nil {
		return fmt.Errorf("admins: %w", err)
	}
	if err := validatePatterns(r.DefaultNamespaces); err != nil {
		return fmt.Errorf("defaultNamespaces: %w", err)
	}
	seen := map[string]bool{}
	for i, t := range r.Teams {
		if t.Name == "" {
			return fmt.Errorf("teams[%d] has no name", i)
		}
		if seen[t.Name] {
			return fmt.Errorf("team %q is listed twice", t.Name)
		}
		seen[t.Name] = true
		if err := t.validate(); err != nil {
			return fmt.Errorf("team %q: %w", t.Name, err)
		}
		if len(t.Groups)+len(t.Users) == 0 {
			return fmt.Errorf("team %q has no groups or users", t.Name)
		}
		if len(t.Namespaces) == 0 {
			return fmt.Errorf("team %q has no namespaces", t.Name)
		}
		if err := validatePatterns(t.Namespaces); err != nil {
			return fmt.Errorf("team %q: %w", t.Name, err)
		}
	}
	return nil
}

var (
	namespaceName   = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)
	namespacePrefix = regexp.MustCompile(`^[a-z0-9][-a-z0-9]{0,62}$`)
)

func validatePatterns(patterns []string) error {
	for _, p := range patterns {
		if p == "*" {
			return errors.New(`"*" would match every namespace; list who should see everything under admins`)
		}
		if prefix, ok := strings.CutSuffix(p, "*"); ok && namespacePrefix.MatchString(prefix) {
			continue
		}
		if !namespaceName.MatchString(p) {
			return fmt.Errorf(`%q must be a namespace name, or a prefix ending in "*"`, p)
		}
	}
	return nil
}

// resolve returns what u may see, and the names of the Teams u is in. Someone
// in several Teams gets all of their namespaces; someone in none, and not an
// Admin, gets DefaultNamespaces.
func (r *Rules) resolve(u User) (topology.Scope, []string) {
	var teams, patterns []string
	for _, t := range r.Teams {
		if t.match(u) {
			teams = append(teams, t.Name)
			patterns = append(patterns, t.Namespaces...)
		}
	}
	if r.Admins.match(u) {
		return topology.FullScope(), teams
	}
	if len(teams) == 0 {
		patterns = r.DefaultNamespaces
	}
	var names, prefixes []string
	for _, p := range patterns {
		if prefix, ok := strings.CutSuffix(p, "*"); ok {
			prefixes = append(prefixes, prefix)
		} else {
			names = append(names, p)
		}
	}
	return topology.LimitedScope(names, prefixes, r.OtherNamespaces == OthersShow), teams
}

package api

import (
	"encoding/json"
	"log/slog"
	"net/http"

	"github.com/rafaelpissolatto/kubelynx/internal/access"
)

// meResponse is the JSON shape served by /api/me. User is empty when sign-in
// is off. Limited means access rules leave some namespaces out, and
// HasNamespaces that they allow at least one, with traffic or not.
type meResponse struct {
	Mode          string   `json:"mode"`
	User          string   `json:"user"`
	Limited       bool     `json:"limited"`
	HasNamespaces bool     `json:"hasNamespaces"`
	Teams         []string `json:"teams"`
}

// MeHandler serves GET /api/me: the sign-in mode, and who the user is.
func MeHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := access.FromContext(r.Context())
		resp := meResponse{
			Mode:          id.Mode,
			User:          id.User,
			Limited:       id.Scope.Limited(),
			HasNamespaces: !id.Scope.Empty(),
			Teams:         id.Teams,
		}
		// Always a JSON array, never null.
		if resp.Teams == nil {
			resp.Teams = []string{}
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(resp); err != nil {
			slog.ErrorContext(r.Context(), "encoding me response", "error", err)
		}
	}
}

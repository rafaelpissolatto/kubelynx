package access

import (
	"crypto/rand"
	"crypto/sha256"
	"sync"
	"time"
)

// maxSessions bounds the memory sessions take: a user in many groups takes a
// few KB, and the chart limits the pod to 128 MiB.
const maxSessions = 2000

// sessions remembers who signed in, in memory only: a restart signs everyone
// out (ADR 0007).
type sessions struct {
	lifetime time.Duration
	max      int
	now      func() time.Time

	mu   sync.Mutex
	byID map[sessionKey]session
}

// sessionKey is the SHA-256 of a session's ID. Only the browser has the ID.
type sessionKey [sha256.Size]byte

type session struct {
	user    User
	expires time.Time
}

func newSessions(lifetime time.Duration) *sessions {
	return &sessions{lifetime: lifetime, max: maxSessions, now: time.Now, byID: map[sessionKey]session{}}
}

// create starts a session and returns its ID. When there are too many, the
// one closest to its end makes room.
func (s *sessions) create(user User) string {
	id := rand.Text()
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if len(s.byID) >= s.max {
		var oldest sessionKey
		var oldestExpires time.Time
		for key, sess := range s.byID {
			if !now.Before(sess.expires) {
				delete(s.byID, key)
			} else if oldestExpires.IsZero() || sess.expires.Before(oldestExpires) {
				oldest, oldestExpires = key, sess.expires
			}
		}
		if len(s.byID) >= s.max {
			delete(s.byID, oldest)
		}
	}
	s.byID[sha256.Sum256([]byte(id))] = session{user: user, expires: now.Add(s.lifetime)}
	return id
}

func (s *sessions) user(id string) (User, bool) {
	key := sha256.Sum256([]byte(id))
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.byID[key]
	if !ok {
		return User{}, false
	}
	if !s.now().Before(sess.expires) {
		delete(s.byID, key)
		return User{}, false
	}
	return sess.user, true
}

func (s *sessions) end(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.byID, sha256.Sum256([]byte(id)))
}

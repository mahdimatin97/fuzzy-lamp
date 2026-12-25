package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

const (
	keepFor     = 7 * 24 * time.Hour
	maxMessages = 3000
)

// Person is one phone. Token signs it in and Topic is its private ntfy topic;
// neither may be sent to other phones.
type Person struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Floor  string `json:"floor"` // "up" or "down"
	Token  string `json:"token"`
	Topic  string `json:"topic"`
	Secure bool   `json:"secure"` // last used the HTTPS page
}

type Message struct {
	ID       string            `json:"id"`
	Time     int64             `json:"time"` // Unix milliseconds
	From     string            `json:"from"`
	FromName string            `json:"fromName"`
	To       []string          `json:"to"`
	ToName   string            `json:"toName"`
	Kind     string            `json:"kind"`
	Text     string            `json:"text"`
	File     bool              `json:"file,omitempty"`
	Replies  map[string]string `json:"replies"`           // person ID to reply key
	Ringing  bool              `json:"ringing,omitempty"` // repeats until answered
}

func (m *Message) visibleTo(id string) bool { return m.From == id || slices.Contains(m.To, id) }

// Store keeps the phones and the last days of messages in one JSON file.
type Store struct {
	mu       sync.Mutex
	dir      string
	People   []*Person              `json:"people"`
	Messages []*Message             `json:"messages"`
	streams  map[chan []byte]string // to person ID
}

func openStore(dir string) (*Store, error) {
	s := &Store{dir: dir, streams: map[chan []byte]string{}}
	if err := os.MkdirAll(filepath.Join(dir, "files"), 0o700); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(filepath.Join(dir, "shop.json"))
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	} else if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, s); err != nil {
		return nil, err
	}
	for _, m := range s.Messages {
		m.Ringing = false
	}
	return s, nil
}

func (s *Store) file(id string) string { return filepath.Join(s.dir, "files", id) }

// save drops old messages and writes the file. The caller holds mu.
func (s *Store) save() error {
	cutoff := time.Now().Add(-keepFor).UnixMilli()
	for len(s.Messages) > 0 && (s.Messages[0].Time < cutoff || len(s.Messages) > maxMessages) {
		if s.Messages[0].File {
			os.Remove(s.file(s.Messages[0].ID))
		}
		s.Messages = s.Messages[1:]
	}
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	name := filepath.Join(s.dir, "shop.json")
	if err := os.WriteFile(name+".tmp", b, 0o600); err != nil {
		return err
	}
	return os.Rename(name+".tmp", name)
}

func (s *Store) person(match func(*Person) bool) *Person {
	if i := slices.IndexFunc(s.People, match); i >= 0 {
		return s.People[i]
	}
	return nil
}

func (s *Store) message(id string) *Message {
	if i := slices.IndexFunc(s.Messages, func(m *Message) bool { return m.ID == id }); i >= 0 {
		return s.Messages[i]
	}
	return nil
}

// publicPeople is what every phone may know about the others. The caller holds mu.
func (s *Store) publicPeople() []map[string]any {
	list := []map[string]any{}
	for _, p := range s.People {
		open := false
		for _, id := range s.streams {
			open = open || id == p.ID
		}
		list = append(list, map[string]any{"id": p.ID, "name": p.Name, "floor": p.Floor, "open": open})
	}
	return list
}

// push sends an event to the open pages of everyone for whom want is true. A page
// that cannot keep up is disconnected; it reconnects and gets the full state. The caller holds mu.
func (s *Store) push(kind string, data any, want func(id string) bool) {
	b, _ := json.Marshal(map[string]any{"type": kind, "data": data})
	for ch, id := range s.streams {
		if !want(id) {
			continue
		}
		select {
		case ch <- b:
		default:
			delete(s.streams, ch)
			close(ch)
		}
	}
}

func (s *Store) pushMessage(m *Message) { s.push("message", m, m.visibleTo) }
func (s *Store) pushPeople() {
	s.push("people", s.publicPeople(), func(string) bool { return true })
}

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

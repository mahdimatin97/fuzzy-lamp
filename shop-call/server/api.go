package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"heckel.io/ntfy/v2/log"
)

const (
	ringEvery = 10 * time.Second
	ringTimes = 12
	maxUpload = 5 << 20
)

type choice struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

var (
	comeChoices  = []choice{{"ok", "✅ باشه، اومدم"}, {"five", "⏳ ۵ دقیقه دیگه"}, {"no", "❌ الان نمی‌تونم"}}
	otherChoices = []choice{{"yes", "👍 باشه"}, {"five", "⏳ ۵ دقیقه دیگه"}, {"nope", "❌ نه"}}
	choices      = map[string][]choice{
		"call": comeChoices, "urgent": comeChoices, "serve": otherChoices,
		"text": otherChoices, "voice": otherChoices, "photo": otherChoices,
	}
)

type API struct {
	store *Store
	code  string
	ip    string
}

func (a *API) register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/join", a.join)
	mux.HandleFunc("GET /api/events", a.signedIn(a.events))
	mux.HandleFunc("POST /api/send", a.signedIn(a.send))
	mux.HandleFunc("POST /api/reply", a.signedIn(a.reply))
	mux.HandleFunc("POST /api/stop", a.signedIn(a.stop))
	mux.HandleFunc("GET /api/file/{id}", a.signedIn(a.serveFile))
	mux.HandleFunc("/api/", http.NotFound) // never falls through to ntfy
}

func reject(w http.ResponseWriter, status int, text string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": text})
}

func (a *API) signedIn(next func(http.ResponseWriter, *http.Request, *Person)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := r.URL.Query().Get("t")
		a.store.mu.Lock()
		p := a.store.person(func(p *Person) bool { return subtle.ConstantTimeCompare([]byte(p.Token), []byte(token)) == 1 })
		a.store.mu.Unlock()
		if p == nil {
			reject(w, http.StatusUnauthorized, "این گوشی ثبت نشده؛ QR را دوباره اسکن کنید")
			return
		}
		next(w, r, p)
	}
}

func (a *API) join(w http.ResponseWriter, r *http.Request) {
	var in struct{ Code, Name, Floor string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil {
		reject(w, http.StatusBadRequest, "درخواست نامعتبر")
		return
	}
	in.Name = strings.Join(strings.Fields(in.Name), " ")
	if subtle.ConstantTimeCompare([]byte(in.Code), []byte(a.code)) != 1 {
		reject(w, http.StatusForbidden, "این QR قدیمی است؛ QR جدید را از کامپیوتر اسکن کنید")
		return
	}
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 30 || (in.Floor != "up" && in.Floor != "down") {
		reject(w, http.StatusBadRequest, "اسم و طبقه را وارد کنید")
		return
	}
	s := a.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.person(func(p *Person) bool { return p.Name == in.Name }) != nil {
		reject(w, http.StatusConflict, "این اسم قبلاً ثبت شده؛ اسم دیگری بنویسید یا قبلی را از صفحه‌ی کامپیوتر حذف کنید")
		return
	}
	if len(s.People) >= 50 {
		reject(w, http.StatusConflict, "تعداد گوشی‌ها پر شده است")
		return
	}
	p := &Person{ID: randomHex(4), Name: in.Name, Floor: in.Floor, Token: randomHex(16), Topic: "shop-" + randomHex(12)}
	s.People = append(s.People, p)
	if err := s.save(); err != nil {
		s.People = s.People[:len(s.People)-1]
		log.Warn("cannot save: %v", err)
		reject(w, http.StatusInternalServerError, "ذخیره نشد؛ فضای کامپیوتر را چک کنید")
		return
	}
	s.pushPeople()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"token": p.Token})
}

func (a *API) remove(id string) error {
	s := a.store
	s.mu.Lock()
	defer s.mu.Unlock()
	s.People = slices.DeleteFunc(s.People, func(p *Person) bool { return p.ID == id })
	for ch, person := range s.streams {
		if person == id {
			delete(s.streams, ch)
			close(ch)
		}
	}
	s.pushPeople()
	return s.save()
}

// events streams the full state first, then every change, with a heartbeat for the connection light.
func (a *API) events(w http.ResponseWriter, r *http.Request, me *Person) {
	s := a.store
	ch := make(chan []byte, 64)
	s.mu.Lock()
	me.Secure = r.TLS != nil
	s.streams[ch] = me.ID
	visible := []*Message{}
	for _, m := range s.Messages {
		if m.visibleTo(me.ID) {
			visible = append(visible, m)
		}
	}
	visible = visible[max(0, len(visible)-300):]
	first, _ := json.Marshal(map[string]any{"type": "state", "data": map[string]any{
		"me":     map[string]string{"id": me.ID, "name": me.Name, "floor": me.Floor, "topic": me.Topic},
		"people": s.publicPeople(), "messages": visible, "choices": choices, "now": time.Now().UnixMilli(),
	}})
	s.pushPeople()
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.streams, ch)
		s.pushPeople()
		s.mu.Unlock()
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	rc := http.NewResponseController(w)
	write := func(b []byte) bool {
		rc.SetWriteDeadline(time.Now().Add(15 * time.Second))
		_, err := fmt.Fprintf(w, "data: %s\n\n", b)
		return err == nil && rc.Flush() == nil
	}
	if !write(first) {
		return
	}
	beat := time.NewTicker(8 * time.Second)
	defer beat.Stop()
	for {
		select {
		case b, ok := <-ch:
			if !ok || !write(b) {
				return
			}
		case <-beat.C:
			if !write([]byte(`{"type":"beat"}`)) {
				return
			}
		case <-r.Context().Done():
			return
		}
	}
}

// send takes kind and to in the query, and text in the query or a voice/photo file as the body.
func (a *API) send(w http.ResponseWriter, r *http.Request, me *Person) {
	q := r.URL.Query()
	kind, to, text := q.Get("kind"), q.Get("to"), strings.TrimSpace(q.Get("text"))
	if choices[kind] == nil || utf8.RuneCountInString(text) > 500 {
		reject(w, http.StatusBadRequest, "پیام نامعتبر یا خیلی بلند است")
		return
	}
	isFile := kind == "voice" || kind == "photo"
	var body []byte
	if isFile {
		var err error
		if body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, maxUpload)); err != nil {
			reject(w, http.StatusRequestEntityTooLarge, "فایل خیلی بزرگ است")
			return
		}
		want := map[string]string{"voice": "audio/wave", "photo": "image/jpeg"}[kind]
		if http.DetectContentType(body) != want {
			reject(w, http.StatusUnsupportedMediaType, "این فایل پشتیبانی نمی‌شود")
			return
		}
	} else if text == "" {
		reject(w, http.StatusBadRequest, "پیام خالی است")
		return
	}

	s := a.store
	s.mu.Lock()
	defer s.mu.Unlock()
	m := &Message{ID: randomHex(8), Time: time.Now().UnixMilli(), From: me.ID, FromName: me.Name, To: []string{},
		Kind: kind, Text: text, File: isFile, Replies: map[string]string{}, Ringing: kind == "urgent"}
	for _, p := range s.People {
		if p.ID != me.ID && (to == "all" || to == p.Floor || to == p.ID) {
			m.To = append(m.To, p.ID)
			m.ToName = p.Name
		}
	}
	if len(m.To) == 0 {
		reject(w, http.StatusConflict, "هنوز کسی آنجا ثبت نشده؛ گوشی او باید اول QR را اسکن کند")
		return
	}
	if name := map[string]string{"all": "همه", "up": "بالا", "down": "پایین"}[to]; name != "" {
		m.ToName = name
	}
	if isFile {
		if err := os.WriteFile(s.file(m.ID), body, 0o600); err != nil {
			log.Warn("cannot save file: %v", err)
			reject(w, http.StatusInternalServerError, "ذخیره نشد؛ فضای کامپیوتر را چک کنید")
			return
		}
	}
	s.Messages = append(s.Messages, m)
	if err := s.save(); err != nil {
		log.Warn("cannot save: %v", err) // still deliver it
	}
	s.pushMessage(m)
	a.notify(m)
	if m.Ringing {
		go a.ring(m)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(m)
}

// ring repeats an urgent call until someone answers, the sender stops it, or it runs out.
func (a *API) ring(m *Message) {
	s := a.store
	for n := 1; n <= ringTimes; n++ {
		time.Sleep(ringEvery)
		s.mu.Lock()
		if !m.Ringing {
			s.mu.Unlock()
			return
		}
		if n == ringTimes {
			m.Ringing = false
			s.pushMessage(m)
		} else {
			s.push("ring", m.ID, func(id string) bool { return slices.Contains(m.To, id) })
			a.notify(m)
		}
		s.mu.Unlock()
	}
}

func (a *API) reply(w http.ResponseWriter, r *http.Request, me *Person) {
	key := r.URL.Query().Get("key")
	s := a.store
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.message(r.URL.Query().Get("id"))
	if m == nil || !slices.Contains(m.To, me.ID) || !slices.ContainsFunc(choices[m.Kind], func(c choice) bool { return c.Key == key }) {
		reject(w, http.StatusNotFound, "این پیام دیگر وجود ندارد")
		return
	}
	m.Replies[me.ID] = key
	a.quiet(m, me.ID)
	if err := s.save(); err != nil {
		log.Warn("cannot save: %v", err)
	}
	s.pushMessage(m)
	if sender := s.person(func(p *Person) bool { return p.ID == m.From }); sender != nil {
		label := ""
		for _, c := range choices[m.Kind] {
			if c.Key == key {
				label = c.Label
			}
		}
		a.publish([]map[string]any{{"topic": sender.Topic, "sequence_id": m.ID, "title": me.Name, "message": label, "priority": 3, "click": a.pageURL(sender)}})
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) stop(w http.ResponseWriter, r *http.Request, me *Person) {
	s := a.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if m := s.message(r.URL.Query().Get("id")); m != nil && m.From == me.ID && m.Ringing {
		a.quiet(m, "")
		s.pushMessage(m)
	}
	w.WriteHeader(http.StatusNoContent)
}

// quiet stops the ringing, and takes the notification off the phone of who answered. The caller holds mu.
func (a *API) quiet(m *Message, who string) {
	m.Ringing = false
	if p := a.store.person(func(p *Person) bool { return p.ID == who }); p != nil {
		go func(target string) {
			req, _ := http.NewRequest(http.MethodDelete, target, nil)
			if res, err := ntfyClient.Do(req); err != nil {
				log.Warn("cannot remove notification: %v", err)
			} else {
				res.Body.Close()
			}
		}("http://" + ntfyAddr + "/" + p.Topic + "/" + m.ID)
	}
}

func (a *API) serveFile(w http.ResponseWriter, r *http.Request, me *Person) {
	s := a.store
	s.mu.Lock()
	m := s.message(r.PathValue("id"))
	ok := m != nil && m.File && m.visibleTo(me.ID)
	s.mu.Unlock()
	if !ok {
		reject(w, http.StatusNotFound, "فایل پیدا نشد")
		return
	}
	w.Header().Set("Content-Type", map[string]string{"voice": "audio/wav", "photo": "image/jpeg"}[m.Kind])
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=604800")
	http.ServeFile(w, r, s.file(m.ID))
}

// ---- notifications through ntfy, for Android phones whose page is closed ----

var ntfyClient = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{}} // no proxy

func (a *API) plainURL() string { return "http://" + a.ip + ":" + httpPort }

func (a *API) pageURL(p *Person) string {
	if p.Secure {
		return "https://" + a.ip + ":" + httpsPort + "/app/#t=" + p.Token
	}
	return a.plainURL() + "/app/#t=" + p.Token
}

// notify tells everyone who has not answered. Repeats share a sequence ID, so
// they ring again without piling up. The caller holds mu.
func (a *API) notify(m *Message) {
	var list []map[string]any
	for _, id := range m.To {
		p := a.store.person(func(p *Person) bool { return p.ID == id })
		if p == nil || m.Replies[id] != "" {
			continue
		}
		title := map[string]string{"call": "🔔 ", "urgent": "🚨 ", "serve": "☕ پذیرایی - ", "voice": "🎙 ", "photo": "📷 "}[m.Kind] + m.FromName
		text := m.Text
		if text == "" {
			text = map[string]string{"voice": "پیام صوتی؛ برای شنیدن بزنید", "photo": "عکس فرستاد"}[m.Kind]
		}
		n := map[string]any{"topic": p.Topic, "sequence_id": m.ID, "title": title, "message": text, "priority": 4, "click": a.pageURL(p)}
		if m.Kind == "urgent" {
			n["priority"] = 5
		}
		if m.Kind == "photo" {
			n["attach"], n["filename"] = a.plainURL()+"/api/file/"+m.ID+"?t="+p.Token, "photo.jpg"
		}
		actions := []map[string]any{}
		for _, c := range choices[m.Kind] {
			q := url.Values{"t": {p.Token}, "id": {m.ID}, "key": {c.Key}}
			// Plain HTTP: the ntfy app does not trust the shop's own certificate.
			actions = append(actions, map[string]any{"action": "http", "label": c.Label, "method": "POST", "clear": true, "url": a.plainURL() + "/api/reply?" + q.Encode()})
		}
		n["actions"] = actions
		list = append(list, n)
	}
	a.publish(list)
}

func (a *API) publish(list []map[string]any) {
	for _, n := range list {
		b, _ := json.Marshal(n)
		go func() {
			res, err := ntfyClient.Post("http://"+ntfyAddr, "application/json", bytes.NewReader(b))
			if err != nil {
				log.Warn("cannot notify: %v", err)
				return
			}
			defer res.Body.Close()
			if res.StatusCode != http.StatusOK {
				text, _ := io.ReadAll(io.LimitReader(res.Body, 500))
				log.Warn("cannot notify: %s %s", res.Status, text)
			}
		}()
	}
}

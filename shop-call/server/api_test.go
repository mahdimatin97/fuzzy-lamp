package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestMessagesStayPrivate(t *testing.T) {
	dir := t.TempDir()
	store, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	a := &API{store: store, code: "shop-code", ip: "192.168.1.2"}
	mux := http.NewServeMux()
	a.register(mux)
	call := func(method, path string, body []byte) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, bytes.NewReader(body)))
		return w
	}
	join := func(code, name, floor string, want int) string {
		b, _ := json.Marshal(map[string]string{"code": code, "name": name, "floor": floor})
		w := call("POST", "/api/join", b)
		if w.Code != want {
			t.Fatalf("join %s: got %d %s", name, w.Code, w.Body)
		}
		var out struct{ Token string }
		json.Unmarshal(w.Body.Bytes(), &out)
		return out.Token
	}
	join("wrong", "X", "up", 403)
	ali, sara, reza := join("shop-code", "Ali", "down", 200), join("shop-code", "Sara", "down", 200), join("shop-code", "Reza", "up", 200)
	join("shop-code", " Ali ", "up", 409)
	saraID := store.People[1].ID

	send := func(token, to, kind, text string, body []byte, want int) Message {
		q := url.Values{"t": {token}, "to": {to}, "kind": {kind}, "text": {text}}
		w := call("POST", "/api/send?"+q.Encode(), body)
		if w.Code != want {
			t.Fatalf("send %s to %s: got %d %s", kind, to, w.Code, w.Body)
		}
		var m Message
		json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	jpeg := append([]byte("\xff\xd8\xff\xe0"), make([]byte, 100)...)
	m := send(ali, saraID, "photo", "", jpeg, 200)
	send(ali, "up", "photo", "", []byte("<html><script>"), 415)
	send(ali, "up", "nonsense", "x", nil, 400)
	send("bad", "up", "text", "x", nil, 401)
	for token, want := range map[string]int{ali: 200, sara: 200, reza: 404, "": 401} {
		if w := call("GET", "/api/file/"+m.ID+"?t="+token, nil); w.Code != want {
			t.Errorf("file: got %d, want %d", w.Code, want)
		}
	}
	if w := call("POST", "/api/reply?key=yes&id="+m.ID+"&t="+reza, nil); w.Code != 404 {
		t.Errorf("outsider replied: %d", w.Code)
	}
	if w := call("POST", "/api/reply?key=yes&id="+m.ID+"&t="+sara, nil); w.Code != 204 {
		t.Errorf("reply: %d", w.Code)
	}
	store.mu.Lock()
	public, _ := json.Marshal(store.publicPeople())
	store.mu.Unlock()
	if strings.Contains(string(public), ali) || strings.Contains(string(public), "shop-") {
		t.Error("tokens leak to other phones")
	}
	again, err := openStore(dir)
	if err != nil || len(again.People) != 3 || len(again.Messages) != 1 || again.Messages[0].Replies[saraID] != "yes" {
		t.Errorf("not kept after a restart: %v", err)
	}
}

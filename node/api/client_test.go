package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/unikii/dsentry/node/types"
)

func TestNewClientNormalizesTrailingSlash(t *testing.T) {
	var gotPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":0,"message":""}`))
	}))
	defer server.Close()

	client := NewClient(server.URL+"/", "key", false)
	if err := client.PushRawsContext(context.Background(), 7, map[int]types.RawEntry{3: {Data: []byte("raw")}}); err != nil {
		t.Fatal(err)
	}
	if gotPath != "/nodes/7/raws" {
		t.Fatalf("request path = %q, want /nodes/7/raws", gotPath)
	}
}

func TestPushMetasReturnsPerItemResults(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":0,"payload":{"results":[{"device_hash":"a","updated":false},{"device_hash":"b","updated":true}]}}`))
	}))
	defer server.Close()

	client := NewClient(server.URL, "key", false)
	results, err := client.PushMetasContext(context.Background(), 7, []types.DeviceMetaEntry{{DeviceHash: "a"}, {DeviceHash: "b"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 2 || results[0].Updated || !results[1].Updated {
		t.Fatalf("results = %+v, want a=false b=true", results)
	}
}

func TestPushRawsReturnsEnvelopeFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":1,"message":"raw push not required"}`))
	}))
	defer server.Close()

	client := &Client{BaseURL: server.URL, PushKey: "key", HTTP: server.Client()}
	err := client.PushRawsContext(context.Background(), 7, map[int]types.RawEntry{3: {Data: []byte("raw")}})
	if err == nil || !strings.Contains(err.Error(), "status=1") {
		t.Fatalf("expected envelope failure, got %v", err)
	}
	if got := APIStatus(err); got != 1 {
		t.Fatalf("APIStatus() = %d, want 1", got)
	}
}

func TestHTTPStatus(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "invalid push key", http.StatusUnauthorized)
	}))
	defer server.Close()

	client := &Client{BaseURL: server.URL, PushKey: "bad", HTTP: server.Client()}
	_, err := client.GetConfigContext(context.Background(), 7)
	if got := HTTPStatus(err); got != http.StatusUnauthorized {
		t.Fatalf("HTTPStatus() = %d, want %d", got, http.StatusUnauthorized)
	}
}

func TestNewClientPreservesProxyAndHTTP2(t *testing.T) {
	client := NewClient("https://hub.example", "key", false)
	tr, ok := client.HTTP.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("transport type = %T, want *http.Transport", client.HTTP.Transport)
	}
	if tr.Proxy == nil {
		t.Fatal("expected ProxyFromEnvironment to be preserved on cloned transport")
	}
	if !tr.ForceAttemptHTTP2 {
		t.Fatal("expected ForceAttemptHTTP2 to be preserved on cloned transport")
	}
}

func TestPushEventsStripsRawDataFromJSONField(t *testing.T) {
	var eventsField string
	var gotRawPart []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		eventsField = r.FormValue("events")
		f, _, err := r.FormFile("3")
		if err == nil {
			gotRawPart, _ = io.ReadAll(f)
			_ = f.Close()
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":0,"message":""}`))
	}))
	defer server.Close()

	client := NewClient(server.URL, "key", false)
	evts := []types.DeviceEvent{{
		DeviceHash: "h1",
		DeviceID:   3,
		EventType:  types.EventTypeSmartFail,
		RawData:    []byte("compressed-bytes"),
	}}
	if err := client.PushEventsContext(context.Background(), 7, evts); err != nil {
		t.Fatal(err)
	}
	if string(gotRawPart) != "compressed-bytes" {
		t.Fatalf("raw multipart bytes = %q, want compressed-bytes", string(gotRawPart))
	}
	var decoded []types.DeviceEvent
	if err := json.Unmarshal([]byte(eventsField), &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded) != 1 || len(decoded[0].RawData) != 0 {
		t.Fatalf("events JSON should omit RawData, got %+v", decoded)
	}
}

func TestRegisterNodeReturnsNilResponseOnAPIError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":101,"message":"Invalid push key"}`))
	}))
	defer server.Close()

	client := NewClient(server.URL, "bad-key", false)
	resp, err := client.RegisterNodeContext(context.Background(), "host", "linux")
	if resp != nil {
		t.Fatalf("expected nil response on API error, got %+v", resp)
	}
	if got := APIStatus(err); got != types.StatusNodeNotRegistered {
		t.Fatalf("APIStatus() = %d, want %d", got, types.StatusNodeNotRegistered)
	}
}

func TestCheckRedirectBlocksHTTPSDowngradeAndStripsCrossHostAuth(t *testing.T) {
	client := NewClient("https://hub.example", "secret-key", false)
	if client.HTTP.CheckRedirect == nil {
		t.Fatal("expected CheckRedirect to be configured")
	}

	prev, _ := http.NewRequest(http.MethodGet, "https://hub.example/nodes/1/configs", nil)
	prev.Header.Set("Authorization", "Bearer secret-key")

	// HTTPS -> HTTP downgrade must be refused.
	downgrade, _ := http.NewRequest(http.MethodGet, "http://hub.example/nodes/1/configs", nil)
	if err := client.HTTP.CheckRedirect(downgrade, []*http.Request{prev}); err == nil {
		t.Fatal("expected HTTPS -> HTTP redirect to be rejected")
	}

	// Cross-host HTTPS redirect must strip Authorization header.
	crossHost, _ := http.NewRequest(http.MethodGet, "https://other.example/nodes/1/configs", nil)
	crossHost.Header.Set("Authorization", "Bearer secret-key")
	if err := client.HTTP.CheckRedirect(crossHost, []*http.Request{prev}); err != nil {
		t.Fatalf("unexpected error on cross-host HTTPS redirect: %v", err)
	}
	if got := crossHost.Header.Get("Authorization"); got != "" {
		t.Fatalf("Authorization leaked across hosts: %q", got)
	}
}

func TestPushEventsKeepsRawDataInlineWhenDeviceIDZero(t *testing.T) {
	var eventsField string
	var hasZeroPart bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		eventsField = r.FormValue("events")
		if f, _, err := r.FormFile("0"); err == nil {
			hasZeroPart = true
			_ = f.Close()
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":0,"message":""}`))
	}))
	defer server.Close()

	client := NewClient(server.URL, "key", false)
	evts := []types.DeviceEvent{
		{DeviceHash: "h1", DeviceID: 0, EventType: types.EventTypeSmartFail, RawData: []byte("raw-1")},
		{DeviceHash: "h2", DeviceID: 0, EventType: types.EventTypeSmartFail, RawData: []byte("raw-2")},
	}
	if err := client.PushEventsContext(context.Background(), 7, evts); err != nil {
		t.Fatal(err)
	}
	if hasZeroPart {
		t.Fatal("DeviceID == 0 events must not upload under multipart key '0'")
	}
	var decoded []types.DeviceEvent
	if err := json.Unmarshal([]byte(eventsField), &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded) != 2 || string(decoded[0].RawData) != "raw-1" || string(decoded[1].RawData) != "raw-2" {
		t.Fatalf("expected inline RawData preserved for both DeviceID==0 events, got %+v", decoded)
	}
}

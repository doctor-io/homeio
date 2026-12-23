package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func sessionCookie() *http.Cookie {
	payload := "11111111-2222-3333-4444-555555555555." + strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
	mac := hmac.New(sha256.New, sessionSecret)
	mac.Write([]byte(payload))
	return &http.Cookie{Name: "homeio_session", Value: payload + "." + hex.EncodeToString(mac.Sum(nil))}
}

func upload(t *testing.T, dest string, files map[string]string) map[string]any {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("path", dest)
	for name, content := range files {
		w, _ := mw.CreateFormFile("file", name)
		_, _ = w.Write([]byte(content))
	}
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/upload", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(sessionCookie())
	rec := httptest.NewRecorder()
	handleUpload(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out["data"].(map[string]any)
}

func TestFolderUploadKeepsItsTree(t *testing.T) {
	filesRoot = t.TempDir()
	sessionSecret = []byte("test-secret")

	data := upload(t, "", map[string]string{"photos/2024/a.txt": "a", "photos/b.txt": "b", "photos/2023/a.txt": "older"})
	if len(data["uploaded"].([]any)) != 3 {
		t.Fatalf("want 3 uploaded, got %v", data)
	}
	for path, want := range map[string]string{"photos/2024/a.txt": "a", "photos/b.txt": "b", "photos/2023/a.txt": "older"} {
		got, err := os.ReadFile(filepath.Join(filesRoot, path))
		if err != nil || string(got) != want {
			t.Fatalf("%s: got %q, %v", path, got, err)
		}
	}
}

func TestFolderUploadRefusesUnsafeOrSymlinkedFolders(t *testing.T) {
	filesRoot = t.TempDir()
	sessionSecret = []byte("test-secret")
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(filesRoot, "link")); err != nil {
		t.Fatal(err)
	}

	data := upload(t, "", map[string]string{"../x.txt": "x", "a/../../y.txt": "y", ".hidden/z.txt": "z", "link/w.txt": "w"})
	if n := len(data["uploaded"].([]any)); n != 0 {
		t.Fatalf("want nothing uploaded, got %v", data)
	}
	if entries, _ := os.ReadDir(outside); len(entries) != 0 {
		t.Fatalf("a file went through the symlink: %v", entries)
	}
}

func TestUploadDestinationIsARealFolderAtEveryLevel(t *testing.T) {
	filesRoot = t.TempDir()
	sessionSecret = []byte("test-secret")
	outside := t.TempDir()
	for _, dir := range []string{filepath.Join(outside, "sub"), filepath.Join(filesRoot, "docs", "2024")} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(outside, filepath.Join(filesRoot, "docs", "link")); err != nil {
		t.Fatal(err)
	}

	for _, dest := range []string{"docs/link", "docs/link/sub", "docs/missing"} {
		data := upload(t, dest, map[string]string{"a.txt": "a", "new/b.txt": "b"})
		if n := len(data["uploaded"].([]any)); n != 0 {
			t.Fatalf("%s: want nothing uploaded, got %v", dest, data)
		}
	}
	if entries, _ := os.ReadDir(filepath.Join(outside, "sub")); len(entries) != 0 {
		t.Fatalf("a file went through the symlink: %v", entries)
	}

	data := upload(t, "docs/2024", map[string]string{"a.txt": "a", "new/b.txt": "b"})
	if n := len(data["uploaded"].([]any)); n != 2 {
		t.Fatalf("want both files in a real nested folder, got %v", data)
	}
}

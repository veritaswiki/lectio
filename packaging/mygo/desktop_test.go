package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRingBufferTruncatesToMaxLines(t *testing.T) {
	var buf ringBuffer
	for i := 1; i <= 100; i++ {
		_, _ = fmt.Fprintf(&buf, "line-%d\r\n", i)
	}
	lines := strings.Split(buf.String(), "\n")
	if len(lines) != maxRingLines {
		t.Fatalf("expected %d lines, got %d", maxRingLines, len(lines))
	}
	if lines[0] != "line-21" || lines[len(lines)-1] != "line-100" {
		t.Fatalf("unexpected bounds: first=%q last=%q", lines[0], lines[len(lines)-1])
	}
}

func TestHasAppResources(t *testing.T) {
	dir := t.TempDir()
	if hasAppResources(dir) {
		t.Fatal("expected empty dir to fail resource check")
	}
	if err := os.MkdirAll(filepath.Join(dir, "app", "server"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "app", "server", "standalone.ts"), []byte("// ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	nodePath := nodeBinaryPath(dir)
	if err := os.MkdirAll(filepath.Dir(nodePath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(nodePath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !hasAppResources(dir) {
		t.Fatal("expected populated resource dir to pass")
	}
}

func TestEnsureSeedIdempotentAndPreservesExistingDb(t *testing.T) {
	res := t.TempDir()
	seed := filepath.Join(res, "seed")
	if err := os.MkdirAll(filepath.Join(seed, "mirror"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seed, "symbiote.db"), []byte("sqlite-seed"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seed, "manifest.json"), []byte(`{"v":1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seed, "mirror", "vocabulary.md"), []byte("# Vocab"), 0o644); err != nil {
		t.Fatal(err)
	}

	data := filepath.Join(t.TempDir(), "Symbiote")
	seeded, err := ensureSeed(res, data)
	if err != nil {
		t.Fatalf("first ensureSeed failed: %v", err)
	}
	if !seeded {
		t.Fatal("expected first ensureSeed to return seeded=true")
	}
	if _, err := os.Stat(filepath.Join(data, "manifest.json")); !os.IsNotExist(err) {
		t.Fatal("manifest.json should be stored as .seed.json, not at data root")
	}
	if _, err := os.Stat(filepath.Join(data, ".seed.json")); err != nil {
		t.Fatalf("expected .seed.json: %v", err)
	}

	// Mutate db and verify second ensureSeed never overwrites user data
	if err := os.WriteFile(filepath.Join(data, "symbiote.db"), []byte("user-modified"), 0o644); err != nil {
		t.Fatal(err)
	}
	seeded2, err := ensureSeed(res, data)
	if err != nil {
		t.Fatalf("second ensureSeed failed: %v", err)
	}
	if seeded2 {
		t.Fatal("expected second ensureSeed to return seeded=false")
	}
	got, _ := os.ReadFile(filepath.Join(data, "symbiote.db"))
	if string(got) != "user-modified" {
		t.Fatalf("user db was overwritten: %q", string(got))
	}
}

func TestErrorHTMLEscapesUntrustedContent(t *testing.T) {
	out := errorHTML("Err <script>", "Summary & Co", `<img src=x onerror="alert(1)">`)
	if strings.Contains(out, "<script>") || strings.Contains(out, "<img ") {
		t.Fatalf("expected HTML escaping, got: %s", out)
	}
	if !strings.Contains(out, "&lt;script&gt;") || !strings.Contains(out, "&lt;img src=x") {
		t.Fatalf("missing escaped entities in: %s", out)
	}
	if !strings.Contains(out, "<title>Lectio</title>") {
		t.Fatalf("expected Lectio title in errorHTML, got: %s", out)
	}
}

func TestDataDirEnvPrecedence(t *testing.T) {
	t.Setenv("LECTIO_DATA_DIR", "/tmp/lectio-preferred")
	t.Setenv("SYMBIOTE_DATA_DIR", "/tmp/symbiote-legacy")
	got, err := dataDir()
	if err != nil {
		t.Fatalf("dataDir failed: %v", err)
	}
	if got != "/tmp/lectio-preferred" {
		t.Fatalf("expected LECTIO_DATA_DIR precedence, got %q", got)
	}

	t.Setenv("LECTIO_DATA_DIR", "")
	gotLegacy, err := dataDir()
	if err != nil {
		t.Fatalf("dataDir legacy fallback failed: %v", err)
	}
	if gotLegacy != "/tmp/symbiote-legacy" {
		t.Fatalf("expected SYMBIOTE_DATA_DIR fallback, got %q", gotLegacy)
	}
}

package main

import (
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ensureSeed 首次启动把随包的真实数据快照种进数据目录。
// 只在「没有 symbiote.db 且没有 .seed.json」时执行，绝不覆盖用户已有库。
func ensureSeed(resources, data string) (bool, error) {
	seedDir := filepath.Join(resources, "seed")
	if info, err := os.Stat(seedDir); err != nil || !info.IsDir() {
		return false, nil
	}
	if _, err := os.Stat(filepath.Join(data, "symbiote.db")); err == nil {
		return false, nil
	}
	if _, err := os.Stat(filepath.Join(data, ".seed.json")); err == nil {
		return false, nil
	}
	if err := os.MkdirAll(data, 0o755); err != nil {
		return false, err
	}

	staging := filepath.Join(data, ".seed-staging")
	if err := os.RemoveAll(staging); err != nil {
		return false, err
	}
	defer func() {
		_ = os.RemoveAll(staging)
	}()

	if err := copyTree(seedDir, staging); err != nil {
		return false, fmt.Errorf("copy seed: %w", err)
	}
	entries, err := os.ReadDir(staging)
	if err != nil {
		return false, err
	}
	for _, entry := range entries {
		// manifest 只作为种子元数据写进 .seed.json，不散落到用户数据根目录。
		if entry.Name() == "manifest.json" {
			continue
		}
		src := filepath.Join(staging, entry.Name())
		dst := filepath.Join(data, entry.Name())
		if _, err := os.Stat(dst); err == nil {
			return false, fmt.Errorf("seed target already exists: %s", dst)
		}
		if err := os.Rename(src, dst); err != nil {
			return false, fmt.Errorf("move seed %s: %w", entry.Name(), err)
		}
	}

	manifest := []byte(`{"seeded_at":"` + time.Now().UTC().Format(time.RFC3339) + `","source":"bundled-seed"}` + "\n")
	if raw, err := os.ReadFile(filepath.Join(seedDir, "manifest.json")); err == nil {
		manifest = raw
	}
	if err := os.WriteFile(filepath.Join(data, ".seed.json"), manifest, 0o644); err != nil {
		return false, err
	}
	return true, nil
}

func copyTree(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("not a directory: %s", src)
	}
	if err := os.MkdirAll(dst, info.Mode().Perm()); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		from := filepath.Join(src, entry.Name())
		to := filepath.Join(dst, entry.Name())
		child, err := entry.Info()
		if err != nil {
			return err
		}
		if child.IsDir() {
			if err := copyTree(from, to); err != nil {
				return err
			}
			continue
		}
		if err := copyRegularFile(from, to, child.Mode().Perm()); err != nil {
			return err
		}
	}
	return nil
}

func copyRegularFile(from, to string, perm os.FileMode) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

// ensureDailyBackup 每日启动前执行一次一致性备份（VACUUM INTO），失败只记日志不阻断启动。
func ensureDailyBackup(resources, data string) error {
	script := filepath.Join(resources, "app", "scripts", "backup-data.mjs")
	if _, err := os.Stat(script); err != nil {
		return nil
	}
	if _, err := os.Stat(filepath.Join(data, "symbiote.db")); err != nil {
		return nil
	}
	backupRoot, err := defaultBackupDir()
	if err != nil {
		return err
	}
	now := time.Now()
	lectioPrefix := fmt.Sprintf("lectio-%04d-%02d-%02d_", now.Year(), int(now.Month()), now.Day())
	legacyPrefix := fmt.Sprintf("symbiote-%04d-%02d-%02d_", now.Year(), int(now.Month()), now.Day())
	if entries, err := os.ReadDir(backupRoot); err == nil {
		for _, entry := range entries {
			if entry.IsDir() && (strings.HasPrefix(entry.Name(), lectioPrefix) || strings.HasPrefix(entry.Name(), legacyPrefix)) {
				return nil
			}
		}
	}
	node := nodeBinaryPath(resources)
	if _, err := os.Stat(node); err != nil {
		return nil
	}
	if err := os.MkdirAll(backupRoot, 0o700); err != nil {
		return err
	}
	cmd := exec.Command(node, script,
		"--data-dir", data,
		"--backup-dir", backupRoot,
		"--keep-days", "14",
		"--prune",
	)
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		log.Printf("[desktop] backup: %s", strings.TrimSpace(string(out)))
	}
	if err != nil {
		return fmt.Errorf("daily backup: %w", err)
	}
	return nil
}

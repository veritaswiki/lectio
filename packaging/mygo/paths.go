package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	appName       = "Lectio"
	legacyAppName = "Symbiote"
	appIdentifier = "wiki.lectio.workbench"
)

func nodeBinaryPath(resources string) string {
	bin := filepath.Join(resources, "runtime", "node", "node")
	if runtime.GOOS == "windows" {
		return bin + ".exe"
	}
	return bin
}

func pythonLauncherPath(resources string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(resources, "runtime", "python", "python.exe")
	}
	return filepath.Join(resources, "runtime", "python", "bin", "python3.sh")
}

func hasAppResources(dir string) bool {
	if dir == "" {
		return false
	}
	required := []string{
		filepath.Join(dir, "app", "server", "standalone.ts"),
		nodeBinaryPath(dir),
	}
	for _, full := range required {
		if _, err := os.Stat(full); err != nil {
			return false
		}
	}
	return true
}

func resolveResourcesDir(frameworkResourcesDir string) (string, error) {
	// mygo build 会把 resources/ 放到 PathResources；直接 go build 时
	// PathResources 是 build/，真正的资源在上一级 packaging/mygo/resources。
	if hasAppResources(frameworkResourcesDir) {
		return filepath.Clean(frameworkResourcesDir), nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	candidates := []string{
		filepath.Dir(exe),
		filepath.Join(filepath.Dir(exe), "resources"),
		filepath.Join(filepath.Dir(exe), "..", "resources"),
	}
	for _, candidate := range candidates {
		if hasAppResources(candidate) {
			return filepath.Clean(candidate), nil
		}
	}
	return "", fmt.Errorf("resources not found near %s", exe)
}

func dataDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("LECTIO_DATA_DIR")); v != "" {
		return v, nil
	}
	if v := strings.TrimSpace(os.Getenv("SYMBIOTE_DATA_DIR")); v != "" {
		return v, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	// macOS/Windows 优先兼容既有 Symbiote 数据目录，避免升级丢失本地库；Linux 保持 ~/Documents/Symbiote 兼容。
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		if base, err := os.UserConfigDir(); err == nil && base != "" {
			legacy := filepath.Join(base, legacyAppName)
			if _, err := os.Stat(legacy); err == nil {
				return legacy, nil
			}
			return filepath.Join(base, appName), nil
		}
	}
	legacy := filepath.Join(home, "Documents", legacyAppName)
	if _, err := os.Stat(legacy); err == nil {
		return legacy, nil
	}
	return filepath.Join(home, "Documents", legacyAppName), nil
}

func defaultBackupDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("LECTIO_BACKUP_DIR")); v != "" {
		return v, nil
	}
	if v := strings.TrimSpace(os.Getenv("SYMBIOTE_BACKUP_DIR")); v != "" {
		return v, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		if base, err := os.UserConfigDir(); err == nil && base != "" {
			legacy := filepath.Join(base, legacyAppName+"-backups")
			if _, err := os.Stat(legacy); err == nil {
				return legacy, nil
			}
			return filepath.Join(base, appName+"-backups"), nil
		}
	}
	return filepath.Join(home, "Documents", legacyAppName+"-backups"), nil
}

package main

import (
	"bytes"
	"log"
	"log/slog"
	"strings"
	"testing"
)

func TestParseLogLevel(t *testing.T) {
	for value, want := range map[string]slog.Level{
		"debug": slog.LevelDebug,
		"info":  slog.LevelInfo,
		"warn":  slog.LevelWarn,
		"error": slog.LevelError,
	} {
		got, err := parseLogLevel(value)
		if err != nil || got != want {
			t.Errorf("parseLogLevel(%q) = %v, %v; want %v", value, got, err, want)
		}
	}
	for _, value := range []string{"DEBUG", "info+2", "trace", "", "Info", "warning", " info"} {
		if got, err := parseLogLevel(value); err == nil {
			t.Errorf("parseLogLevel(%q) = %v; want an error", value, got)
		}
	}
}

// Not parallel: it changes the default logger's output and level.
func TestLogLevelFiltersDefaultLogger(t *testing.T) {
	var buf bytes.Buffer
	previousOutput := log.Writer()
	log.SetOutput(&buf)
	previousLevel := slog.SetLogLoggerLevel(slog.LevelInfo)
	t.Cleanup(func() {
		log.SetOutput(previousOutput)
		slog.SetLogLoggerLevel(previousLevel)
	})

	for _, tc := range []struct {
		level   string
		log     func(string, ...any)
		written bool
	}{
		{"debug", slog.Debug, true},
		{"info", slog.Debug, false},
		{"info", slog.Info, true},
		{"warn", slog.Info, false},
	} {
		level, err := parseLogLevel(tc.level)
		if err != nil {
			t.Fatal(err)
		}
		slog.SetLogLoggerLevel(level)
		buf.Reset()
		tc.log("probe message")
		if got := strings.Contains(buf.String(), "probe message"); got != tc.written {
			t.Errorf("at %s: written = %v, want %v (output %q)", tc.level, got, tc.written, buf.String())
		}
	}
}

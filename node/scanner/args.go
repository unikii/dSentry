package scanner

import (
	"fmt"
	"runtime"
	"strings"
)

// splitCommandArgs handles the small shell-like syntax needed by smartctl
// configuration without invoking a shell.
func splitCommandArgs(input string) ([]string, error) {
	return splitCommandArgsForOS(input, runtime.GOOS == "windows")
}

func splitCommandArgsForOS(input string, isWindows bool) ([]string, error) {
	var args []string
	var current strings.Builder
	var quote rune
	escaped := false
	haveValue := false

	flush := func() {
		if haveValue {
			args = append(args, current.String())
			current.Reset()
			haveValue = false
		}
	}

	runes := []rune(input)
	for i, r := range runes {
		if escaped {
			current.WriteRune(r)
			haveValue = true
			escaped = false
			continue
		}
		if r == '\\' && quote != '\'' {
			// On Windows, preserve literal path backslashes (e.g. C:\foo\bar)
			// and only treat backslash as an escape before a double quote.
			if !isWindows || (i+1 < len(runes) && runes[i+1] == '"') {
				escaped = true
				haveValue = true
				continue
			}
		}
		if quote != 0 {
			if r == quote {
				quote = 0
			} else {
				current.WriteRune(r)
				haveValue = true
			}
			continue
		}
		if r == '\'' || r == '"' {
			quote = r
			haveValue = true
		} else if strings.ContainsRune(" \t\r\n", r) {
			flush()
		} else {
			current.WriteRune(r)
			haveValue = true
		}
	}

	if escaped {
		return nil, fmt.Errorf("trailing escape")
	}
	if quote != 0 {
		return nil, fmt.Errorf("unterminated quote")
	}
	flush()
	return args, nil
}

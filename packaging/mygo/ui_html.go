package main

import "html"

const bootPageStyles = `:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;
font:15px/1.7 "Inter","Noto Sans SC","PingFang SC",sans-serif;
background:light-dark(#fafaf8,#0e0d0c);color:light-dark(#0a0a0a,#f2efe8)}
main{max-width:38rem;padding:3rem}
h1{font-size:1.5rem;font-weight:600;letter-spacing:-0.02em;margin:0 0 .6rem}
p{color:light-dark(#525252,#a8a296);margin:0 0 1rem}
code,pre{font:12px/1.55 "JetBrains Mono",ui-monospace,monospace;
background:light-dark(#f0f0ee,#191816);border:1px solid light-dark(#d4d4d2,#35322d)}
pre{padding:1rem;overflow:auto;max-height:18rem;white-space:pre-wrap;margin:0}`

func statusHTML(title, message string) string {
	return `<!doctype html><meta charset="utf-8"><title>Lectio</title><style>` +
		bootPageStyles +
		`</style><main><h1>` + html.EscapeString(title) + `</h1><p>` +
		html.EscapeString(message) + `</p></main>`
}

func errorHTML(title, summary, detail string) string {
	block := ""
	if detail != "" {
		block = `<pre>` + html.EscapeString(detail) + `</pre>`
	}
	return `<!doctype html><meta charset="utf-8"><title>Lectio</title><style>` +
		bootPageStyles +
		`</style><main><h1>` + html.EscapeString(title) + `</h1><p>` +
		html.EscapeString(summary) + `</p>` + block + `</main>`
}

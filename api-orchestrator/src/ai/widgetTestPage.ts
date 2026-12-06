// Customize widget's test page (/__ai/agents/widget-test.html): a plain sample website with the widget floating on
// it in preview mode, so a design can be tried the way visitors will see it. The console tab that opened the page sends
// the design and appearance being edited; replies and calls on it are samples and never reach the agent.

export const WIDGET_TEST_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Widget test page</title>
<style>
*{box-sizing:border-box}
body{margin:0;font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2433;background:#fff;color-scheme:light}
.note{padding:9px 20px;background:#1d2433;color:#e8ecf5;font-size:13px;text-align:center}
.note strong{color:#fff}
header{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:20px 6vw;border-bottom:1px solid #eceff5}
.brand{font-weight:750;font-size:19px;letter-spacing:-.01em}.brand span{color:#6b7385;font-weight:500}
nav{display:flex;gap:26px;font-size:15px;color:#4a5263}
.hero{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:48px;align-items:center;padding:72px 6vw 64px;background:linear-gradient(180deg,#f6f8fc,#fff)}
.eyebrow{margin:0 0 14px;font-size:13px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#6b7385}
h1{margin:0 0 18px;font-size:clamp(34px,4.6vw,54px);line-height:1.08;letter-spacing:-.02em}
.lead{margin:0 0 28px;max-width:560px;font-size:18px;color:#4a5263}
.cta{display:inline-block;padding:13px 24px;border-radius:999px;background:#1d2433;color:#fff;font-weight:600}
.panel-art{height:300px;border-radius:24px;background:radial-gradient(60% 70% at 30% 30%,#dfe6f5,transparent),radial-gradient(50% 60% at 75% 70%,#eef1f7,transparent),#f1f4fa;border:1px solid #e6eaf2}
section.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px;padding:56px 6vw}
.card{padding:26px;border:1px solid #e6eaf2;border-radius:18px}
.card h3{margin:0 0 8px;font-size:19px}.card p{margin:0;color:#5a6274}
.band{margin:0 6vw 60px;padding:44px;border-radius:24px;background:#f6f8fc}
.band h2{margin:0 0 10px;font-size:28px;letter-spacing:-.01em}.band p{margin:0;max-width:640px;color:#4a5263}
footer{padding:30px 6vw 120px;border-top:1px solid #eceff5;font-size:14px;color:#7a8294}
@media (max-width:760px){.hero{grid-template-columns:1fr;padding-top:44px}.panel-art{display:none}section.cards{grid-template-columns:1fr}nav{display:none}.band{padding:28px}}
</style></head>
<body>
<div class="note"><strong>Widget test page.</strong> A sample website showing your widget as visitors will see it. Replies and calls here are samples. Changes in Customize widget show up here as you make them. No widget? Open this page with Test page in Customize widget.</div>
<header><div class="brand">Your company <span>· sample site</span></div><nav><span>Products</span><span>Pricing</span><span>Support</span><span>Contact</span></nav></header>
<main>
<div class="hero"><div><p class="eyebrow">Welcome</p><h1>A website your visitors already know their way around.</h1>
<p class="lead">This page stands in for your site, so you can check the widget's size, colors and position against real page content before you publish it.</p>
<span class="cta">Get started</span></div><div class="panel-art" aria-hidden="true"></div></div>
<section class="cards"><div class="card"><h3>Answers any time</h3><p>Visitors ask questions by chat or voice and get answers straight away.</p></div>
<div class="card"><h3>Your look</h3><p>The widget uses the design, texts and color you choose in Customize widget.</p></div>
<div class="card"><h3>On every page</h3><p>One embed code adds it to every page of your site, in the corner you pick.</p></div></section>
<div class="band"><h2>Scroll and click around</h2><p>Open the widget from its launcher, send a message, expand it, or start a sample call to see the voice screen. The widget stays in its corner while the page scrolls underneath.</p></div>
</main>
<footer>Sample website · for testing the widget only</footer>
<script defer src="./widget.js" data-widget-preview></script>
</body></html>`;

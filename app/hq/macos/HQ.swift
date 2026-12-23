// The HQ Mac app: a native window around http://localhost:<port> (the HQ server runs as a LaunchAgent).
// Its name, port and LaunchAgent label come from Info.plist (HQName, HQPort, HQLabel), which build-app.sh writes from hq.config.json.
// Dock badge = DMs + comments waiting for a reply + posts waiting for review.
import Cocoa
import WebKit

let INFO = Bundle.main.infoDictionary ?? [:]
let NAME = INFO["HQName"] as? String ?? "HQ"
let PORT = Int(INFO["HQPort"] as? String ?? "") ?? 4848
let LABEL = INFO["HQLabel"] as? String ?? "com.hqstarter.myhq"
let HQ = URL(string: "http://localhost:\(PORT)/")!
// Height of the HQ's top bar inside the Mac app, in points: the height of a standard unified toolbar, so macOS itself
// centres the red / yellow / green dots in it (the page sets --top to the same value under .in-mac-app).
let BAR: CGFloat = 52
let HQ_BG = NSColor(red: 20 / 255, green: 20 / 255, blue: 21 / 255, alpha: 1) // --bg in src/styles.css (#141415)

// The page covers the whole window (full-bleed, like Netflix), so there's no title bar to grab.
// DragBar is a see-through strip over the page's top bar. The page reports where its top-bar buttons are; over those
// the strip lets the click through to the page. Anywhere else a press drags the window, and a double-click zooms or
// minimises, following the Mac's setting. It's an ordinary view, so macOS handles the first click on a background HQ
// the normal way: HQ comes to the front and the red / yellow / green dots light up. (Catching that click in
// NSWindow.sendEvent, as before, could leave HQ in front with grey dots.)
final class DragBar: NSView {
    var noDrag: [CGRect] = []   // top-bar buttons, links and open menus, in page coordinates (top-left origin)
    var enabled = true          // false while a sheet or dialog covers the page
    var zoom: CGFloat = 1       // the page's zoom: its coordinates × zoom = points

    override var isFlipped: Bool { true } // top-left origin, like the page
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard enabled, let w = window, !w.styleMask.contains(.fullScreen) else { return nil }
        let p = convert(point, from: superview)
        let q = CGPoint(x: p.x / zoom, y: p.y / zoom)
        guard bounds.contains(p), !noDrag.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(q) }) else { return nil }
        return self
    }
    override func mouseDown(with event: NSEvent) {
        guard let w = window else { return }
        if event.clickCount == 2 {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize" {
            case "Minimize": w.miniaturize(nil)
            case "None": break
            default: w.zoom(nil)
            }
        } else {
            w.performDrag(with: event)
        }
    }
}

// The page's right-click menu without the browser-only items (Reload, Back, Forward, Inspect Element…), like a native app.
final class HQWebView: WKWebView {
    static let browserOnly: Set<String> = ["WKMenuItemIdentifierReload", "WKMenuItemIdentifierGoBack", "WKMenuItemIdentifierGoForward",
        "WKMenuItemIdentifierInspectElement", "WKMenuItemIdentifierOpenFrameInNewWindow", "WKMenuItemIdentifierOpenLinkInNewWindow",
        "WKMenuItemIdentifierOpenImageInNewWindow", "WKMenuItemIdentifierOpenMediaInNewWindow"]
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        for item in menu.items where HQWebView.browserOnly.contains(item.identifier?.rawValue ?? "") { menu.removeItem(item) }
        while menu.items.first?.isSeparatorItem == true { menu.removeItem(at: 0) }
        while menu.items.last?.isSeparatorItem == true { menu.removeItem(at: menu.items.count - 1) }
        super.willOpenMenu(menu, with: event)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let dragBar = DragBar()
    var badgeTimer: Timer?
    var startURL = HQ // after a restart (--restore): the page you were on
    var saving: [ObjectIdentifier: URL] = [:] // downloads on their way
    var crashes: [Date] = []

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        if CommandLine.arguments.contains("--restore"), let s = UserDefaults.standard.string(forKey: "lastURL"),
           let u = URL(string: s), u.host == "localhost", u.port == PORT { startURL = u }
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        // Let the page know it runs inside the Mac app (it leaves room for the window buttons and reports its bar).
        cfg.userContentController.addUserScript(WKUserScript(source: "document.documentElement.classList.add('in-mac-app')", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController.add(self, name: "hqBar")
        cfg.userContentController.add(self, name: "hqClip") // page → Mac clipboard (e.g. the Edits project name)
        web = HQWebView(frame: .zero, configuration: cfg)
        web.underPageBackgroundColor = HQ_BG // no light edge when the page bounces
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.allowsBackForwardNavigationGestures = true

        let size = NSRect(x: 0, y: 0, width: 1440, height: 920)
        window = NSWindow(contentRect: size,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = NAME
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = HQ_BG
        window.minSize = NSSize(width: 980, height: 640)
        // An empty unified toolbar makes the title bar 52pt tall, the way Notes and Mail do it. macOS then places the
        // red / yellow / green dots itself and redraws them when HQ comes to the front or goes to the back.
        // (Moving the dots by hand into a stretched title bar left them grey until hovered.)
        let toolbar = NSToolbar(identifier: "HQToolbar")
        toolbar.allowsUserCustomization = false
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        window.toolbarStyle = .unified
        window.titlebarSeparatorStyle = .none
        let root = NSView(frame: size) // the page, with the drag strip over its top bar
        web.frame = root.bounds
        web.autoresizingMask = [.width, .height]
        root.addSubview(web)
        dragBar.frame = NSRect(x: 0, y: size.height - BAR, width: size.width, height: BAR)
        dragBar.autoresizingMask = [.width, .minYMargin]
        root.addSubview(dragBar)
        let zoom = UserDefaults.standard.double(forKey: "zoom")
        if zoom > 0 { setZoom(zoom) }
        window.contentView = root
        window.initialFirstResponder = web // typing and ⌘K go to the page
        window.center()
        window.setFrameAutosaveName("\(LABEL).main")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        loadWhenReady(attempt: 0)
        badgeTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in self?.updateBadge() }
    }

    // Messages from the page: where the top-bar buttons are, and whether a sheet is open.
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        if m.name == "hqClip", let text = m.body as? String {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return
        }
        guard m.name == "hqBar", let body = m.body as? [String: Any] else { return }
        dragBar.enabled = body["enabled"] as? Bool ?? true
        dragBar.noDrag = (body["rects"] as? [[Double]] ?? []).compactMap { r in r.count == 4 ? CGRect(x: r[0], y: r[1], width: r[2], height: r[3]) : nil }
    }

    // The server may still be starting right after login: wait for it, and nudge launchd if needed.
    func loadWhenReady(attempt: Int) {
        var req = URLRequest(url: HQ.appendingPathComponent("api/dashboard"))
        req.timeoutInterval = 2
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            DispatchQueue.main.async {
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    self.web.load(URLRequest(url: self.startURL))
                    self.startURL = HQ
                    self.updateBadge()
                } else {
                    if attempt == 0 { self.showWaiting() }
                    if attempt == 2 {
                        let p = Process()
                        p.launchPath = "/bin/launchctl"
                        p.arguments = ["kickstart", "gui/\(getuid())/\(LABEL)"]
                        try? p.run()
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { self.loadWhenReady(attempt: attempt + 1) }
                }
            }
        }.resume()
    }

    func showWaiting(_ text: String = "Starting \(NAME)…") {
        web.loadHTMLString("""
        <html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#141415;color:#85858b;font:500 14px -apple-system">
        <div style="text-align:center"><div style="width:28px;height:28px;margin:0 auto 14px;border:3px solid #2a2a2d;border-top-color:#2563eb;border-radius:50%;animation:s 1s linear infinite"></div>\(text)</div>
        <style>@keyframes s{to{transform:rotate(360deg)}}</style></body></html>
        """, baseURL: nil)
    }

    func updateBadge() {
        URLSession.shared.dataTask(with: HQ.appendingPathComponent("api/dashboard")) { data, _, _ in
            guard let data = data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let needs = j["needs"] as? [String: Any] else { return }
            let n = (needs["comments"] as? Int ?? 0) + (needs["dms"] as? Int ?? 0) + ((needs["review"] as? [Any])?.count ?? 0)
            DispatchQueue.main.async { NSApp.dockTile.badgeLabel = n > 0 ? String(n) : nil }
        }.resume()
    }

    // Links to Instagram, Meta, Drive… open in the default browser. The HQ itself stays in the window.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if a.shouldPerformDownload { decisionHandler(.download); return }
        if let url = a.request.url, let host = url.host, host != "localhost", host != "127.0.0.1", a.navigationType == .linkActivated || a.targetFrame == nil {
            if host.hasSuffix("instagram.com") && url.path.hasPrefix("/oauth") { decisionHandler(.allow); return }
            NSWorkspace.shared.open(url); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    // A file the window can't show (a zip, a CSV): saved, never opened over HQ.
    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(r.canShowMIMEType ? .allow : .download)
    }
    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }
    // Downloads go to the Downloads folder under their own name, never over a file that's there. The Dock's Downloads bounces.
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        let base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
        var to = dir.appendingPathComponent(name), n = 2
        while FileManager.default.fileExists(atPath: to.path) {
            to = dir.appendingPathComponent("\(base) \(n)" + (ext.isEmpty ? "" : ".\(ext)")); n += 1
        }
        saving[ObjectIdentifier(d)] = to
        completionHandler(to)
    }
    func downloadDidFinish(_ d: WKDownload) {
        guard let to = saving.removeValue(forKey: ObjectIdentifier(d)) else { return }
        DistributedNotificationCenter.default().post(name: Notification.Name("com.apple.DownloadFileFinished"), object: to.path)
    }
    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) { saving.removeValue(forKey: ObjectIdentifier(d)) }

    // macOS can drop the page's own process (after a long sleep, or when memory is short), which leaves the window
    // empty: load the page again where it was.
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        startURL = w.url ?? HQ
        // Again and again within a minute: Home, after a breather, in case the page itself is what does it.
        crashes = crashes.filter { $0.timeIntervalSinceNow > -60 } + [Date()]
        if crashes.count > 3 { startURL = HQ; DispatchQueue.main.asyncAfter(deadline: .now() + 15) { self.loadWhenReady(attempt: 1) } }
        else { loadWhenReady(attempt: 1) }
    }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let url = a.request.url { NSWorkspace.shared.open(url) }
        return nil
    }
    // File picker for "Add files".
    func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = p.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
    }
    // alert() / confirm() from the page.
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK")
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
    }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { failed(e) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failed(e) }
    // A load that turned into a download (102) or gave way to a newer one isn't a failure: the page is still there.
    func failed(_ e: Error) {
        let c = (e as NSError).code
        if c != 102 && c != NSURLErrorCancelled { loadWhenReady(attempt: 1) }
    }

    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows v: Bool) -> Bool {
        if !v { window.makeKeyAndOrderFront(nil) }
        return true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }

    // Remember the page, so a restart (or the next launch with --restore) opens where you were.
    func saveURL() {
        if let u = web?.url, u.host == "localhost" { UserDefaults.standard.set(u.absoluteString, forKey: "lastURL") }
    }
    func applicationWillTerminate(_ n: Notification) { saveURL() }

    // <App> → Restart <App> (⌥⌘R): bin/restart.sh builds what changed, restarts the server and reopens
    // this window on the same page. It runs on its own, so it carries on after this app quits.
    @objc func restartHQ() {
        guard let root = Bundle.main.object(forInfoDictionaryKey: "HQRoot") as? String else { return }
        saveURL()
        showWaiting("Restarting \(NAME)…")
        let p = Process()
        p.launchPath = "/bin/bash"
        p.arguments = ["-c", "nohup \"$0\" --open >> \"$1\" 2>&1 &", root + "/bin/restart.sh", root + "/data/restart.log"]
        try? p.run()
        // If the restart failed (e.g. the screens didn't build), don't leave the spinner up.
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) { [weak self] in self?.loadWhenReady(attempt: 0) }
    }

    @objc func reload() { web.reload() }
    @objc func openInBrowser() { NSWorkspace.shared.open(web.url ?? HQ) }
    // Go and File: the page does the work. The route comes from the menu item, never from outside.
    @objc func go(_ i: NSMenuItem) { if let r = i.representedObject as? String { page("window.dispatchEvent(new CustomEvent('hq-menu', { detail: { go: '\(r)' } }))") } }
    @objc func newPost() { page("window.dispatchEvent(new CustomEvent('hq-menu', { detail: { new: true } }))") }
    @objc func search() { press("k", "metaKey: true, ") }
    func press(_ k: String, _ extra: String = "") { page("window.dispatchEvent(new KeyboardEvent('keydown', { key: '\(k)', \(extra)bubbles: true }))") }
    func page(_ js: String) { window.makeKeyAndOrderFront(nil); web.evaluateJavaScript(js, completionHandler: nil) }
    @objc func bigger() { setZoom(web.pageZoom + 0.1) }
    @objc func smaller() { setZoom(web.pageZoom - 0.1) }
    @objc func actualSize() { setZoom(1) }
    // Under 80% the page would slide beneath the red / yellow / green dots. The drag strip grows and shrinks with the page's top bar.
    func setZoom(_ to: CGFloat) {
        let z = (min(1.5, max(0.8, to)) * 10).rounded() / 10
        web.pageZoom = z
        dragBar.zoom = z
        if let h = dragBar.superview?.bounds.height { dragBar.frame = NSRect(x: 0, y: h - BAR * z, width: dragBar.frame.width, height: BAR * z) }
        UserDefaults.standard.set(Double(z), forKey: "zoom")
    }

    func buildMenu() {
        let main = NSMenu()
        func item(_ t: String, _ a: Selector?, _ k: String, _ m: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = m; return i
        }
        let app = NSMenu()
        app.addItem(item("About \(NAME)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""))
        app.addItem(.separator())
        let prefs = item("Settings…", #selector(go(_:)), ","); prefs.representedObject = "settings"
        app.addItem(prefs)
        app.addItem(item("Restart \(NAME)", #selector(restartHQ), "r", [.command, .option]))
        app.addItem(.separator())
        app.addItem(item("Hide \(NAME)", #selector(NSApplication.hide(_:)), "h"))
        app.addItem(item("Quit \(NAME)", #selector(NSApplication.terminate(_:)), "q"))
        let file = NSMenu(title: "File")
        file.addItem(item("New Post", #selector(newPost), "n"))
        file.addItem(item("Search…", #selector(search), "k"))
        file.addItem(.separator())
        file.addItem(item("Close Window", #selector(NSWindow.performClose(_:)), "w"))
        let edit = NSMenu(title: "Edit")
        edit.addItem(item("Undo", Selector(("undo:")), "z"))
        edit.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
        edit.addItem(.separator())
        edit.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
        edit.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
        edit.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
        edit.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
        let view = NSMenu(title: "View")
        view.addItem(item("Reload", #selector(reload), "r"))
        view.addItem(.separator())
        view.addItem(item("Actual Size", #selector(actualSize), "0"))
        view.addItem(item("Zoom In", #selector(bigger), "+"))
        let plus = item("Zoom In", #selector(bigger), "=") // ⌘+ without Shift, as in Safari
        plus.isHidden = true; plus.allowsKeyEquivalentWhenHidden = true
        view.addItem(plus)
        view.addItem(item("Zoom Out", #selector(smaller), "-"))
        view.addItem(.separator())
        view.addItem(item("Open in Browser", #selector(openInBrowser), "o", [.command, .shift]))
        view.addItem(item("Toggle Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
        let goTo = NSMenu(title: "Go")
        for (n, (t, r)) in [("Home", "today"), ("Pipeline", "pipeline"), ("Planner", "planner"), ("Inbox", "inbox"), ("Insights", "insights"), ("Trending", "swipe"), ("Scripts", "scripts")].enumerated() {
            let i = item(t, #selector(go(_:)), String(n + 1)); i.representedObject = r; goTo.addItem(i)
        }
        let win = NSMenu(title: "Window")
        win.addItem(item("Minimize", #selector(NSWindow.miniaturize(_:)), "m"))
        for (t, m) in [(NAME, app), ("File", file), ("Edit", edit), ("View", view), ("Go", goTo), ("Window", win)] {
            let top = NSMenuItem(title: t, action: nil, keyEquivalent: ""); top.submenu = m; main.addItem(top)
        }
        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()

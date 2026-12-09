import UIKit
import WebKit
import AVFoundation
import Network

/// SulcisOca: il gioco web gira in locale dentro WKWebView. Online: si apre il gioco servito da un server SulcisOca.
/// Multigiocatore locale: LanHTTP serve il gioco agli altri telefoni e passa le richieste /api alla pagina (lan.js).
/// I file del gioco (cartella "www" nell'app) vengono serviti con lo schema sulcisoca://app/…
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        try? AVAudioSession.sharedInstance().setCategory(.playback, options: [.mixWithOthers])   // la musica si sente anche col tasto silenzioso
        try? AVAudioSession.sharedInstance().setActive(true)
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = GameViewController()
        window?.makeKeyAndVisible()
        return true
    }
}

final class LocalFiles: NSObject, WKURLSchemeHandler {
    private let root = Bundle.main.resourceURL!.appendingPathComponent("www", isDirectory: true)
    static let mime: [String: String] = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "json": "application/json; charset=utf-8", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
        "svg": "image/svg+xml", "mp3": "audio/mpeg", "ogg": "audio/ogg", "wav": "audio/wav", "m4a": "audio/mp4"]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var path = url.path.removingPercentEncoding ?? url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let file = root.appendingPathComponent(String(path.dropFirst()))
        guard file.standardizedFileURL.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!)
            task.didReceive(Data()); task.didFinish(); return
        }
        let type = LocalFiles.mime[file.pathExtension.lowercased()] ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                        headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-cache"])!)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// Server HTTP minimale (Network.framework) per il multigiocatore locale.
final class LanHTTP {
    private let queue = DispatchQueue(label: "sulcisoca.lan")
    private var listener: NWListener?
    private var pending: [Int: NWConnection] = [:]
    private var nextId = 0
    private let root = Bundle.main.resourceURL!.appendingPathComponent("www", isDirectory: true)
    var forward: ((Int, String, String, String, String) -> Void)?

    func start(port: UInt16, done: @escaping (String?) -> Void) {
        queue.async {
            if self.listener != nil { done(nil); return }
            do {
                let params = NWParameters.tcp
                params.allowLocalEndpointReuse = true
                guard let p = NWEndpoint.Port(rawValue: port) else { done("porta non valida"); return }
                let l = try NWListener(using: params, on: p)
                var answered = false
                l.stateUpdateHandler = { st in
                    switch st {
                    case .ready: if !answered { answered = true; done(nil) }
                    case .failed(let e): if !answered { answered = true; done("\(e)") }; self.listener = nil
                    default: break
                    }
                }
                l.newConnectionHandler = { [weak self] c in self?.accept(c) }
                self.listener = l
                l.start(queue: self.queue)
            } catch { done("\(error)") }
        }
    }

    func stop() {
        queue.async {
            self.listener?.cancel(); self.listener = nil
            for c in self.pending.values { c.cancel() }
            self.pending.removeAll()
        }
    }

    func reply(_ rid: Int, status: Int, body: String) {
        queue.async {
            guard let c = self.pending.removeValue(forKey: rid) else { return }
            self.send(c, status: status, type: "application/json", data: Data(body.utf8))
        }
    }

    private func accept(_ c: NWConnection) {
        c.start(queue: queue)
        receive(c, [])
    }

    private func receive(_ c: NWConnection, _ buf: [UInt8]) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isDone, err in
            guard let self = self else { return }
            var b = buf
            if let d = data { b.append(contentsOf: d) }
            if self.process(c, b) { return }
            if isDone || err != nil || b.count > 8_000_000 { c.cancel() } else { self.receive(c, b) }
        }
    }

    /// true se la richiesta era completa ed è stata gestita
    private func process(_ c: NWConnection, _ b: [UInt8]) -> Bool {
        let sep: [UInt8] = [13, 10, 13, 10]
        var end = -1
        if b.count >= 4 { for i in 0...(b.count - 4) where b[i] == sep[0] && b[i + 1] == sep[1] && b[i + 2] == sep[2] && b[i + 3] == sep[3] { end = i; break } }
        if end < 0 { return false }
        let head = String(decoding: b[0..<end], as: UTF8.self)
        var lines = head.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ").map(String.init)
        var len = 0
        for l in lines {
            let kv = l.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            if kv.count == 2 && kv[0].lowercased() == "content-length" { len = Int(kv[1]) ?? 0 }
        }
        let start = end + 4
        if b.count - start < len { return false }
        let body = String(decoding: b[start..<(start + len)], as: UTF8.self)
        guard first.count >= 2 else { c.cancel(); return true }
        let method = first[0].uppercased(), target = first[1]
        var path = target, query = ""
        if let q = target.firstIndex(of: "?") { path = String(target[..<q]); query = String(target[target.index(after: q)...]) }
        path = path.removingPercentEncoding ?? path
        if method == "OPTIONS" { send(c, status: 204, type: "text/plain", data: Data()); return true }
        if path.hasPrefix("/api/") {
            nextId += 1
            let rid = nextId
            pending[rid] = c
            forward?(rid, method, path, query, body)
            queue.asyncAfter(deadline: .now() + 25) { [weak self] in
                guard let self = self, let c = self.pending.removeValue(forKey: rid) else { return }
                self.send(c, status: 504, type: "application/json", data: Data("{\"error\":\"L'host non risponde\"}".utf8))
            }
            return true
        }
        if path == "/" || path.isEmpty { path = "/index.html" }
        let file = root.appendingPathComponent(String(path.dropFirst()))
        guard !path.contains(".."), file.standardizedFileURL.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            send(c, status: 404, type: "text/plain", data: Data("non trovato".utf8)); return true
        }
        send(c, status: 200, type: LocalFiles.mime[file.pathExtension.lowercased()] ?? "application/octet-stream", data: method == "HEAD" ? Data() : data)
        return true
    }

    private func send(_ c: NWConnection, status: Int, type: String, data: Data) {
        let reason = status == 200 ? "OK" : status == 204 ? "No Content" : status == 404 ? "Not Found" : "Status"
        var out = Data(("HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(data.count)\r\nCache-Control: no-store\r\n"
            + "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n").utf8)
        out.append(data)
        c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
    }

    /// IPv4 della rete locale: Wi-Fi (en0) o hotspot (bridge100)
    static func localIps() -> [String] {
        var best: [String] = [], other: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return [] }
        defer { freeifaddrs(ifaddr) }
        var p: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = p {
            let ifa = cur.pointee
            if let sa = ifa.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET), (ifa.ifa_flags & UInt32(IFF_LOOPBACK)) == 0, (ifa.ifa_flags & UInt32(IFF_UP)) != 0 {
                let name = String(cString: ifa.ifa_name)
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let ip = String(cString: host)
                    let priv = ip.hasPrefix("192.168.") || ip.hasPrefix("10.") || ip.hasPrefix("172.")
                    if priv { if name == "en0" || name.hasPrefix("bridge") { best.append(ip) } else if name.hasPrefix("en") { other.append(ip) } }
                }
            }
            p = ifa.ifa_next
        }
        return best + other
    }

    /// cerca partite: /api/lanhello su tutta la propria rete /24
    static func scan(port: Int, done: @escaping ([String: Any]) -> Void) {
        let mine = localIps()
        if mine.isEmpty { done(["error": "Non sei collegato a nessuna rete Wi-Fi.", "hosts": []]); return }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 2
        cfg.timeoutIntervalForResource = 3
        cfg.httpMaximumConnectionsPerHost = 2
        let session = URLSession(configuration: cfg)
        let group = DispatchGroup(), lock = NSLock()
        var hosts: [[String: Any]] = []
        for ip in mine {
            let pre = ip.split(separator: ".").dropLast().joined(separator: ".") + "."
            for i in 1..<255 {
                let target = pre + String(i)
                guard let url = URL(string: "http://\(target):\(port)/api/lanhello") else { continue }
                group.enter()
                session.dataTask(with: url) { data, _, _ in
                    if let d = data, var o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], (o["sulcis"] as? String) == "lan" {
                        o["ip"] = target; o.removeValue(forKey: "sulcis")
                        lock.lock(); hosts.append(o); lock.unlock()
                    }
                    group.leave()
                }.resume()
            }
        }
        group.notify(queue: .main) { session.finishTasksAndInvalidate(); done(["hosts": hosts]) }
    }
}

/// evita il ciclo di riferimenti WKUserContentController → handler
final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { target?.userContentController(c, didReceive: m) }
}

final class GameViewController: UIViewController, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var web: WKWebView!
    private let lan = LanHTTP()
    private static let start = "sulcisoca://app/index.html"

    override func loadView() {
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(LocalFiles(), forURLScheme: "sulcisoca")
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.userContentController.add(WeakHandler(self), name: "native")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        view = web
        lan.forward = { [weak self] rid, method, path, query, body in
            guard let args = try? JSONSerialization.data(withJSONObject: [rid, method, path, query, body]), let a = String(data: args, encoding: .utf8) else { return }
            DispatchQueue.main.async { self?.web.evaluateJavaScript("window.LanServer&&LanServer.req.apply(LanServer,\(a))", completionHandler: nil) }
        }
        web.load(URLRequest(url: URL(string: GameViewController.start)!))
    }

    deinit { lan.stop() }

    private func callback(_ id: Int, _ res: [String: Any]) {
        guard id > 0, let d = try? JSONSerialization.data(withJSONObject: res), let s = String(data: d, encoding: .utf8) else { return }
        DispatchQueue.main.async { self.web.evaluateJavaScript("window.__nativeCb&&__nativeCb(\(id),\(s))", completionHandler: nil) }
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let str = message.body as? String, let d = str.data(using: .utf8),
              let m = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
        let id = (m["id"] as? Int) ?? 0
        switch m["cmd"] as? String ?? "" {
        case "lanReply":
            lan.reply((m["rid"] as? Int) ?? 0, status: (m["status"] as? Int) ?? 200, body: (m["body"] as? String) ?? "{}")
        case "lanStop":
            lan.stop(); callback(id, ["ok": true])
        case "lanStart":
            lan.start(port: UInt16((m["port"] as? Int) ?? 8080)) { [weak self] err in
                if let e = err { self?.callback(id, ["error": "porta occupata o rete non disponibile (\(e))"]) }
                else { self?.callback(id, ["ip": LanHTTP.localIps().first ?? "(nessuna rete Wi-Fi)"]) }
            }
        case "scan":
            LanHTTP.scan(port: (m["port"] as? Int) ?? 8080) { [weak self] r in self?.callback(id, r) }
        case "version":
            callback(id, ["version": (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "?", "os": "iOS"])
        case "ip":
            callback(id, ["ip": LanHTTP.localIps().first ?? ""])
        default:
            callback(id, ["error": "comando sconosciuto"])
        }
    }

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    // se iOS chiude il processo della pagina (memoria), la ricarica
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let s = action.request.url?.scheme ?? ""
        decisionHandler(s == "sulcisoca" || s == "http" || s == "https" ? .allow : .cancel)   // gioco locale o server SulcisOca (LAN / online)
    }

    // pagina di un server (partita LAN o online): pulsante per tornare al gioco offline
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let u = webView.url, u.scheme != "sulcisoca" else { return }
        webView.evaluateJavaScript("""
        (function(){if(document.getElementById('__off'))return;var b=document.createElement('button');b.id='__off';b.textContent='📴 Offline';\
        b.style.cssText='position:fixed;left:6px;bottom:6px;z-index:99999;padding:6px 10px;border-radius:10px;border:0;background:rgba(30,30,30,.8);color:#fff;font:bold 13px sans-serif';\
        b.onclick=function(){if(confirm('Tornare al gioco offline?'))location.href='\(GameViewController.start)';};document.body.appendChild(b);})();
        """, completionHandler: nil)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let u = (error as NSError).userInfo[NSURLErrorFailingURLStringErrorKey] as? String ?? ""
        if !u.hasPrefix("sulcisoca:") { webView.load(URLRequest(url: URL(string: GameViewController.start + "#neterr")!)) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Annulla", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Annulla", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        present(a, animated: true)
    }
}

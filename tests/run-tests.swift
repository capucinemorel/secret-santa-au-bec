// Lance la suite de tests dans WebKit (le moteur de Safari), sans navigateur visible.
// Usage :
//   python3 -m http.server 8765 &          (depuis la racine du site)
//   ADMIN_KEY='…' swift tests/run-tests.swift [dossier-captures]
// La clé admin n'est jamais écrite dans le dépôt : elle est passée par variable d'environnement.
import AppKit
import WebKit

let base = "http://localhost:8765/index.html"
let shotsDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : nil
let adminKey = ProcessInfo.processInfo.environment["ADMIN_KEY"] ?? ""
let testsJS = try! String(contentsOfFile: "tests/tests.js", encoding: .utf8)

final class Runner: NSObject, WKNavigationDelegate {
    var web: WKWebView!
    var window: NSWindow!
    var onLoad: (() -> Void)?

    func make(width: CGFloat, height: CGFloat) {
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent()
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height), styleMask: [.borderless], backing: .buffered, defer: false)
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height), configuration: conf)
        web.navigationDelegate = self
        window.contentView = web
        window.alphaValue = 0.02
        window.ignoresMouseEvents = true
        window.orderFrontRegardless()
    }

    func load(_ url: String, then: @escaping () -> Void) {
        onLoad = then
        web.load(URLRequest(url: URL(string: url)!))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let cb = onLoad; onLoad = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) { cb?() }
    }

    func js(_ code: String, _ done: @escaping (Any?) -> Void) {
        web.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let v): done(v)
            case .failure(let e): print("Erreur JS : \(e)"); done(nil)
            }
        }
    }

    func shot(_ name: String, _ done: @escaping () -> Void) {
        guard let dir = shotsDir else { done(); return }
        web.takeSnapshot(with: nil) { img, _ in
            if let img = img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
               let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
            }
            done()
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let r = Runner()
var exitCode: Int32 = 0

func wait(_ s: Double, _ f: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }

// Étape 1 : tests fonctionnels (mobile 390×844)
func runSuite() {
    r.make(width: 390, height: 844)
    r.load(base) {
        let keyJSON = String(data: try! JSONSerialization.data(withJSONObject: [adminKey]), encoding: .utf8)!
        r.js("window.__ADMIN_KEY__ = \(keyJSON)[0];\n" + testsJS) { out in
            guard let s = out as? String, let d = s.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else {
                print("La suite n'a pas renvoyé de résultat."); exitCode = 1; screenshots(); return
            }
            (obj["log"] as? [String] ?? []).forEach { print("  • \($0)") }
            let f = obj["failures"] as? Int ?? -1
            print(f == 0 ? "✅ Tous les tests passent." : "❌ \(f) échec(s).")
            if f != 0 { exitCode = 1 }
            screenshots()
        }
    }
}

// Étape 2 : captures d'écran pour contrôle visuel
func screenshots() {
    guard shotsDir != nil else { exit(exitCode) }
    let sizes: [(String, CGFloat, CGFloat)] = [("mobile", 390, 844), ("desktop", 1440, 900)]
    var i = 0
    func next() {
        guard i < sizes.count else { exit(exitCode) }
        let (tag, w, h) = sizes[i]; i += 1
        r.make(width: w, height: h)
        r.load(base) {
            r.shot("\(tag)-1-accueil") {
                let setup = """
                const SS = window.SecretSanta;
                const names = ['Invité A','Invité É','Invitée Ï','Invité D','Invité E','Invité-Composé F','Invité Ö'];
                const t = await SS.encodeDraw('Famille', names, SS.makeAssignments(names));
                location.hash = '#t=' + t; return 1;
                """
                r.js(setup) { _ in wait(2.0) {
                    r.shot("\(tag)-2-qui-es-tu") {
                        r.js("document.querySelector('#guestPills .pill').click(); return 1;") { _ in wait(0.7) {
                            r.shot("\(tag)-3-confirmation") {
                                r.js("document.querySelector('#confirmYes').click(); return 1;") { _ in wait(0.7) {
                                    r.shot("\(tag)-4-bouton") {
                                        r.js("document.querySelector('#drawBtn').click(); return 1;") { _ in wait(1.5) {
                                            r.shot("\(tag)-5-anim-cadeau") { wait(1.0) {
                                                r.shot("\(tag)-6-anim-eclat") { wait(1.3) {
                                                    r.shot("\(tag)-7-anim-carte") { wait(2.6) {
                                                        r.shot("\(tag)-8-resultat") {
                                                            let admin = """
                                                            sessionStorage.setItem('ssab.admin','1');
                                                            localStorage.setItem('ssab.configs', JSON.stringify({version:1,configs:[{id:'a',name:'Famille',guests:['Invité A','Invité É','Invitée Ï'],draw:null},{id:'b',name:'Collègues',guests:[],draw:null}]}));
                                                            localStorage.setItem('ssab.active', JSON.stringify('a'));
                                                            document.querySelector('#gearBtn').click();
                                                            document.querySelector('#generateBtn').click();
                                                            await new Promise(r => setTimeout(r, 1200));
                                                            document.querySelector('#revealBtn').click();
                                                            return 1;
                                                            """
                                                            r.js(admin) { _ in wait(0.6) {
                                                                r.shot("\(tag)-9-admin") {
                                                                    r.js("sessionStorage.clear(); document.querySelector('#adminClose').click(); document.querySelector('#gearBtn').click(); return 1;") { _ in wait(0.6) {
                                                                        r.shot("\(tag)-10-connexion") { next() }
                                                                    } }
                                                                }
                                                            } }
                                                        }
                                                    } }
                                                } }
                                            } }
                                        } }
                                    }
                                } }
                            }
                        } }
                    }
                } }
            }
        }
    }
    next()
}

runSuite()
app.run()

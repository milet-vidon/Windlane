import Foundation
import UIKit
import WebKit

// The C library owns the returned buffer. Copy it immediately and never persist the header.
private struct LocalSession {
    let home: URL
    let token: String

    static func start() -> LocalSession? {
        let files = FileManager.default
        do {
            let base = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                     appropriateFor: nil, create: true)
            var profile = base.appendingPathComponent("Windlane", isDirectory: true)
            try files.createDirectory(at: profile, withIntermediateDirectories: true,
                                      attributes: [.posixPermissions: 0o700])
            var properties = URLResourceValues()
            properties.isExcludedFromBackup = true
            try profile.setResourceValues(properties)

            guard let pointer = profile.path.withCString({ windlane_start($0) }),
                  let message = String(validatingUTF8: pointer) else { return nil }
            let fields = message.components(separatedBy: "\n")
            guard fields.count == 2, let url = URL(string: fields[0]),
                  let port = url.port, (1024...65535).contains(port),
                  fields[0] == "http://127.0.0.1:\(port)/",
                  fields[1].utf8.count == 64, fields[1].allSatisfy({ $0.isASCII && $0.isHexDigit })
            else { return nil }
            return LocalSession(home: url, token: fields[1])
        } catch {
            return nil
        }
    }
}

private final class ConsoleController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let status = UIStackView()
    private let message = UILabel()
    private let retry = UIButton(type: .system)
    private let spinner = UIActivityIndicatorView(style: .large)
    private var home: URL?
    private var browser: WKWebView?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 229/255, green: 72/255, blue: 18/255, alpha: 1)
        status.axis = .vertical
        status.alignment = .center
        status.spacing = 18
        status.translatesAutoresizingMaskIntoConstraints = false
        message.textColor = .white
        message.textAlignment = .center
        message.numberOfLines = 0
        message.font = .preferredFont(forTextStyle: .headline)
        message.adjustsFontForContentSizeCategory = true
        spinner.color = .white
        var style = UIButton.Configuration.filled()
        style.title = "重新打开"
        style.baseBackgroundColor = UIColor(red: 255/255, green: 235/255, blue: 146/255, alpha: 1)
        style.baseForegroundColor = UIColor(red: 67/255, green: 32/255, blue: 7/255, alpha: 1)
        style.buttonSize = .large
        retry.configuration = style
        retry.addTarget(self, action: #selector(start), for: .touchUpInside)
        [spinner, message, retry].forEach { status.addArrangedSubview($0) }
        view.addSubview(status)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            status.widthAnchor.constraint(equalTo: safe.widthAnchor, constant: -48)
        ])
        start()
    }

    @objc private func start() {
        retry.isHidden = true
        status.isHidden = false
        message.text = "正在打开逐风…"
        spinner.startAnimating()
        DispatchQueue.global(qos: .userInitiated).async {
            let session = LocalSession.start()
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                guard let session = session else {
                    self.showFailure()
                    return
                }
                self.open(session)
            }
        }
    }

    private func open(_ session: LocalSession) {
        home = session.home
        let config = WKWebViewConfiguration()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let page = WKWebView(frame: .zero, configuration: config)
        browser = page
        page.uiDelegate = self
        page.navigationDelegate = self
        page.allowsLinkPreview = false
        page.translatesAutoresizingMaskIntoConstraints = false
        page.scrollView.contentInsetAdjustmentBehavior = .never
        page.isHidden = true
        view.insertSubview(page, belowSubview: status)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo: safe.topAnchor),
            page.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            page.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            page.trailingAnchor.constraint(equalTo: safe.trailingAnchor)
        ])
        var request = URLRequest(url: session.home, cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: 15)
        request.setValue(session.token, forHTTPHeaderField: "X-Pace-Token")
        if page.load(request) == nil { showFailure() }
    }

    private func showFailure() {
        browser?.navigationDelegate = nil
        browser?.uiDelegate = nil
        browser?.stopLoading()
        browser?.removeFromSuperview()
        browser = nil
        home = nil
        spinner.stopAnimating()
        message.text = "暂时无法打开本机工作台，请重试。"
        retry.isHidden = false
        status.isHidden = false
    }

    private func localPage(_ url: URL?) -> Bool {
        guard let home = home, let url = url else { return false }
        return url.scheme == home.scheme && url.host == home.host && url.port == home.port
            && url.user == nil && url.password == nil && url.path == "/"
    }

    // Navigation is restricted to the embedded page. HTTPS map tiles are subresources.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = action.targetFrame?.isMainFrame == true && localPage(action.request.url)
            && action.request.httpMethod == "GET"
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard response.isForMainFrame, localPage(response.response.url),
              let http = response.response as? HTTPURLResponse, http.statusCode == 200,
              http.mimeType == "text/html" else {
            decisionHandler(.cancel)
            if response.isForMainFrame && webView === browser { showFailure() }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === browser else { return }
        spinner.stopAnimating()
        status.isHidden = true
        webView.isHidden = false
    }

    private func failed(_ page: WKWebView, _ error: Error) {
        guard page === browser, (error as NSError).code != NSURLErrorCancelled else { return }
        showFailure()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(webView, error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        failed(webView, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === browser { showFailure() }
    }

    private func dialog(_ text: String, from frame: WKFrameInfo) -> UIAlertController? {
        guard let home = home, frame.isMainFrame, frame.securityOrigin.protocol == "http",
              frame.securityOrigin.host == home.host, frame.securityOrigin.port == home.port,
              presentedViewController == nil, view.window != nil else { return nil }
        return UIAlertController(title: "逐风", message: text, preferredStyle: .alert)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard let alert = dialog(message, from: frame) else { completionHandler(); return }
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard let alert = dialog(message, from: frame) else { completionHandler(false); return }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确认", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        guard let alert = dialog(prompt, from: frame) else { completionHandler(nil); return }
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text ?? "")
        })
        present(alert, animated: true)
    }
}

@objc(WindlaneSceneDelegate)
final class WindlaneSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = ConsoleController()
        self.window = window
        window.makeKeyAndVisible()
    }
}

@objc(WindlaneAppDelegate)
final class WindlaneAppDelegate: UIResponder, UIApplicationDelegate {}

UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil,
                  NSStringFromClass(WindlaneAppDelegate.self))

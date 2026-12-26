//! Intercept a private migration document inside WebView2. No socket
//! connection to the process occupying the former port is needed.
use webview2_com::{Microsoft::Web::WebView2::Win32::*, WebResourceRequestedEventHandler};
use windows_core::{HSTRING, Interface};
use windows61::Win32::UI::Shell::SHCreateMemStream;
use wry::{WebView, WebViewExtWindows};

pub fn prepare(view: &WebView, url: &str) -> windows_core::Result<()> {
    let parent = url.trim_end_matches('/').to_owned();
    let web = view.webview();
    let env = view.environment();

    // SAFETY: COM objects belong to this UI thread. The event owns the environment
    // and each response owns its stream, which copies the embedded HTML.
    unsafe {
        for port in super::READER_PORTS {
            let filter = HSTRING::from(format!("http://127.0.0.1:{port}/__reader_legacy"));
            if let Ok(v22) = web.cast::<ICoreWebView2_22>() {
                v22.AddWebResourceRequestedFilterWithRequestSourceKinds(
                    &filter,
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                )?;
            } else {
                web.AddWebResourceRequestedFilter(
                    &filter,
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
                )?;
            }
        }
        let mut ticket = 0;
        let html = format!(
            "<!doctype html><meta charset=utf-8><script>window.readerParent={parent:?};{}</script>",
            include_str!("../assets/web/legacy.js")
        );
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let stream = SHCreateMemStream(Some(html.as_bytes()));
                let response = env.CreateWebResourceResponse(
                    stream.as_ref(),
                    200,
                    &HSTRING::from("OK"),
                    &HSTRING::from(
                        "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store",
                    ),
                )?;
                args.SetResponse(&response)?;
            }
            Ok(())
        }));
        web.add_WebResourceRequested(&handler, &mut ticket)?;
    }
    Ok(())
}

use anyhow::{Context, Result, ensure};
use webview2_com::{
  CapturePreviewCompletedHandler,
  Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
};
use windows::Win32::UI::Shell::{IStream_Read, IStream_Reset, IStream_Size, SHCreateMemStream};
use wry::{WebView, WebViewExtWindows};

pub fn capture(view: &WebView, tx: async_channel::Sender<Result<Vec<u8>>>) -> Result<()> {
  // Capture the page surface only, never the desktop or another window. Keep
  // the COM stream alive on the UI thread until WebView2 reports completion.
  unsafe {
    let stream = SHCreateMemStream(None).context("Unable to allocate a preview stream")?;
    let output = stream.clone();
    let callback = CapturePreviewCompletedHandler::create(Box::new(move |status| {
      let result = (|| -> Result<Vec<u8>> {
        status?;
        let len = IStream_Size(&output)?;
        ensure!((1..=32 * 1024 * 1024).contains(&len), "Invalid browser capture length");
        let mut bytes = vec![0u8; len as usize];
        IStream_Reset(&output)?;
        IStream_Read(&output, bytes.as_mut_ptr().cast(), len as u32)?;
        Ok(bytes)
      })();
      let _ = tx.try_send(result);
      Ok(())
    }));
    view.webview().CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &callback)?;
  }
  Ok(())
}
pub fn stop(view: &WebView) -> Result<()> {
  unsafe {
    view.webview().Stop()?;
  }
  Ok(())
}

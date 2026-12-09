//! Locus (F52): the screens are the WebView's; the Rust bridge to a host's
//! listener (`locus-client`) arrives in the next slice.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
	if let Err(e) = tauri::Builder::default().run(tauri::generate_context!()) {
		eprintln!("locus: {e}");
		std::process::exit(1);
	}
}

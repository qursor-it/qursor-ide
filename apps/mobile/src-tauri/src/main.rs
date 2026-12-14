// The desktop window: for trying the app against a host without a phone.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
	locus_mobile_lib::run()
}

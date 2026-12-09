import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `TAURI_DEV_HOST` is the computer's address when `tauri android dev` runs the
// app on a phone, which then loads this server over the network.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
	plugins: [tailwindcss(), react()],
	clearScreen: false,
	server: {
		port: 1430,
		strictPort: true,
		host: host || false,
		hmr: host ? { protocol: 'ws', host, port: 1431 } : undefined,
	},
});

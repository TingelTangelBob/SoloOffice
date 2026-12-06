import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
// index.html ist für die öffentliche Demo geschrieben („Testdaten bleiben in
// diesem Browser“). Der gehostete/self-gehostete Build darf das nicht anzeigen:
// ohne VITE_DEMO_MODE=true werden Titel und Beschreibung auf das Produkt umgestellt.
function productHtml() {
  return {
    name: 'solooffice-product-html',
    transformIndexHtml(html: string) {
      if (process.env.VITE_DEMO_MODE === 'true') return html;
      return html
        .replace('SoloOffice-Demo – Rechnungen, Angebote, EÜR und Belege ausprobieren. Die Testdaten bleiben in diesem Browser.', 'SoloOffice – Rechnungen, Angebote, EÜR und Belege für Selbstständige und kleine Teams.')
        .replaceAll('SoloOffice-Demo', 'SoloOffice');
    },
  };
}

// Lokale Frontend-Entwicklung gegen ein echtes Backend (z. B. den LAN-Testserver
// über einen SSH-Tunnel): SO_PROXY_TARGET=http://127.0.0.1:8090 leitet /api dorthin.
// SO_PROXY_ORIGIN muss in CORS_ORIGIN des Backends stehen, weil der Dev-Server
// auf einem anderen Port läuft. Ohne SO_PROXY_TARGET bleibt alles wie bisher (Demo).
const proxyTarget = process.env.SO_PROXY_TARGET;
const proxyOrigin = process.env.SO_PROXY_ORIGIN || 'http://localhost:8090';

export default defineConfig({
  plugins: [react(), productHtml()],
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  server: proxyTarget
    ? {
        proxy: {
          '/api': {
            target: proxyTarget,
            changeOrigin: true,
            configure: (proxy) => {
              proxy.on('proxyReq', (proxyReq) => {
                if (proxyReq.getHeader('origin')) proxyReq.setHeader('origin', proxyOrigin);
              });
            },
          },
        },
      }
    : undefined,
});

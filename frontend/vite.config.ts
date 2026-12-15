import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],server:{host:'0.0.0.0',allowedHosts:true,proxy:{'/api':{target:'http://127.0.0.1:8787',changeOrigin:true}}},preview:{host:'0.0.0.0',allowedHosts:true},build:{rollupOptions:{output:{manualChunks(id){if(id.includes('node_modules/recharts')||id.includes('node_modules/victory-vendor'))return 'charts';if(id.includes('node_modules/framer-motion'))return 'motion';if(id.includes('node_modules/react')||id.includes('node_modules/scheduler'))return 'react-vendor';}}}}});

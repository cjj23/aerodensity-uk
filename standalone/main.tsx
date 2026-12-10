import './polyfill.ts';
import './api.ts';
import { createRoot } from 'react-dom/client';
import App from '../src/App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);

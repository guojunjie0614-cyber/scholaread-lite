import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './motion.css';

const el = document.getElementById('root');
if (!el) throw new Error('#root not found');

createRoot(el).render(
  <StrictMode>
    {window.lite ? <App /> : (
      <main role="alert" style={{ maxWidth: 520, margin: '15vh auto', padding: 24 }}>
        <h1>无法连接 ScholarLite 桌面服务</h1>
        <p>请退出并重新打开桌面应用。使用源码时，请在项目目录运行 <code>npm start</code>，不要直接打开 HTML 文件。</p>
      </main>
    )}
  </StrictMode>,
);

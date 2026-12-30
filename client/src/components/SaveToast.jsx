import { useEffect, useState } from 'react';

// One confirmation for every save on every screen.
export default function SaveToast() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    let timer;
    const show = () => {
      setMessage(navigator.onLine ? 'Saved. Syncing now.' : 'Saved on this device. It will sync when you’re online.');
      clearTimeout(timer);
      timer = setTimeout(() => setMessage(''), 3500);
    };
    window.addEventListener('dominion:write-queued', show);
    return () => { window.removeEventListener('dominion:write-queued', show); clearTimeout(timer); };
  }, []);
  return <div className="save-toast" role="status" aria-live="polite">{message}</div>;
}

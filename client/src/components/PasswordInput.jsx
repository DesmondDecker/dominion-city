import { useState } from 'react';

export default function PasswordInput(props) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <input {...props} type={shown ? 'text' : 'password'} />
      <button type="button" className="password-toggle" aria-pressed={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide password' : 'Show password'}
      </button>
    </>
  );
}

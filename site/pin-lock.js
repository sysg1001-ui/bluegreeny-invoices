const sixDigits = /^[0-9]{6}$/;
const pinFormat = /^v1:([0-9a-f]{32}):([0-9a-f]{64})$/;
const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

async function derive(pin, salt) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256,
  );
  return toHex(new Uint8Array(bits));
}

export async function makePinVerifier(pin) {
  if (!sixDigits.test(pin)) throw new Error('PIN은 숫자 6자리여야 합니다.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return 'v1:' + toHex(salt) + ':' + await derive(pin, salt);
}

export async function verifyPin(pin, saved) {
  const match = pinFormat.exec(saved);
  if (!sixDigits.test(pin) || !match) return false;
  const salt = Uint8Array.from(match[1].match(/../g), (byte) => Number.parseInt(byte, 16));
  return await derive(pin, salt) === match[2];
}

export function setupPinLock(key, unlock) {
  const lock = document.getElementById('pin-screen');
  const form = document.getElementById('pin-form');
  const title = document.getElementById('pin-title');
  const intro = document.getElementById('pin-intro');
  const pin = document.getElementById('pin-value');
  const confirmField = document.getElementById('pin-confirm');
  const confirmation = document.getElementById('pin-confirm-row');
  const submit = document.getElementById('pin-submit');
  const status = document.getElementById('pin-status');
  let saved;

  try {
    if (!globalThis.crypto?.subtle) throw new Error();
    saved = localStorage.getItem(key);
    if (saved !== null && !pinFormat.test(saved)) {
      intro.textContent = 'PIN 설정을 읽을 수 없습니다. 장부가 잠긴 상태입니다.';
      return;
    }
  } catch {
    intro.textContent = 'PIN 설정에 연결할 수 없습니다. HTTPS 주소와 브라우저 저장 설정을 확인해 주세요.';
    return;
  }

  const settingUp = saved === null;
  title.textContent = settingUp ? '장부 PIN 설정' : '장부 잠금 해제';
  intro.textContent = settingUp ? '이 브라우저에서 사용할 숫자 6자리를 설정하세요.' :
    '이 브라우저에 설정한 PIN을 입력하세요.';
  confirmation.hidden = !settingUp;
  confirmField.disabled = !settingUp;
  confirmField.required = settingUp;
  pin.autocomplete = settingUp ? 'new-password' : 'current-password';
  submit.textContent = settingUp ? '설정하고 열기' : '잠금 해제';
  form.hidden = false;
  pin.focus();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const entered = pin.value;
    if (!sixDigits.test(entered)) {
      status.textContent = '숫자 6자리를 입력하세요.';
      return;
    }
    if (settingUp && entered !== confirmField.value) {
      status.textContent = '두 PIN이 일치하지 않습니다.';
      confirmField.focus();
      return;
    }
    submit.disabled = true;
    status.textContent = '';
    try {
      if (settingUp) {
        const verifier = await makePinVerifier(entered);
        if (localStorage.getItem(key) !== null) {
          location.reload();
          return;
        }
        localStorage.setItem(key, verifier);
      } else if (!await verifyPin(entered, saved)) {
        status.textContent = 'PIN이 일치하지 않습니다.';
        return;
      } else if (localStorage.getItem(key) !== saved) {
        location.reload();
        return;
      }
      lock.hidden = true;
      unlock();
    } catch {
      status.textContent = 'PIN을 확인하거나 저장하지 못했습니다. 브라우저 저장 설정을 확인해 주세요.';
    } finally {
      form.reset();
      submit.disabled = false;
      if (!lock.hidden) pin.focus();
    }
  });

  window.addEventListener('storage', (event) => {
    if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
      location.reload();
    }
  });
  window.addEventListener('pageshow', ({ persisted }) => {
    if (persisted) location.reload();
  });
}

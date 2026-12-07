import { Alert, Platform } from 'react-native';

/**
 * react-native-web's Alert.alert does nothing, so on the web every alert,
 * confirmation and button menu (e.g. the chat "+" Gallery / Camera / PDF menu)
 * silently failed. This replaces it with a small accessible DOM dialog.
 *
 * Button callbacks run synchronously inside the click handler, so actions that
 * need a user gesture (opening a file picker, camera) still work.
 */

const DIALOG_ID = 'ehealth-web-alert';

function isDark() {
  try {
    const mode = window.localStorage.getItem('@app_theme_preference');
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
  } catch {
    /* ignore */
  }
  return !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

function el(tag, style, text) {
  const node = document.createElement(tag);
  Object.assign(node.style, style);
  if (text != null) node.textContent = text;
  return node;
}

function showDialog(title, message, buttons, options = {}) {
  const dark = isDark();
  const c = dark
    ? { card: '#111827', text: '#F9FAFB', muted: '#9CA3AF', border: '#1F2937', btn: '#1F2937' }
    : { card: '#FFFFFF', text: '#0F172A', muted: '#64748B', border: '#E2E8F0', btn: '#F1F5F9' };

  const list = Array.isArray(buttons) && buttons.length ? buttons : [{ text: 'OK' }];
  const cancelBtn = list.find((b) => b?.style === 'cancel');
  const actionBtns = list.filter((b) => b !== cancelBtn);

  const previouslyFocused = document.activeElement;
  const overlay = el('div', {
    position: 'fixed',
    inset: '0',
    background: 'rgba(15, 23, 42, 0.55)',
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'center',
    zIndex: '2147483000',
    padding: '16px',
    boxSizing: 'border-box',
    fontFamily: 'Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
  });
  overlay.id = DIALOG_ID;
  if (window.innerWidth >= 640) overlay.style.alignItems = 'center';

  const card = el('div', {
    width: '100%',
    maxWidth: '400px',
    background: c.card,
    color: c.text,
    borderRadius: '20px',
    padding: '20px',
    boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
    boxSizing: 'border-box',
  });
  card.setAttribute('role', 'alertdialog');
  card.setAttribute('aria-modal', 'true');

  if (title) {
    const h = el('div', { fontSize: '18px', fontWeight: '700', marginBottom: message ? '6px' : '16px' }, title);
    h.id = `${DIALOG_ID}-title`;
    card.setAttribute('aria-labelledby', h.id);
    card.appendChild(h);
  }
  if (message) {
    const p = el('div', { fontSize: '14px', lineHeight: '20px', color: c.muted, marginBottom: '16px', whiteSpace: 'pre-line' }, message);
    card.appendChild(p);
  }

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    try {
      previouslyFocused?.focus?.();
    } catch {
      /* ignore */
    }
  };

  const run = (btn) => {
    close();
    // Synchronous: keeps the user gesture for file inputs / camera.
    btn?.onPress?.();
  };

  const stacked = actionBtns.length > 1 || (actionBtns.length === 1 && cancelBtn && (actionBtns[0].text || '').length > 14);
  const row = el('div', { display: 'flex', flexDirection: stacked ? 'column' : 'row-reverse', gap: '8px' });

  const makeButton = (btn, kind) => {
    const primary = kind === 'primary';
    const destructive = btn?.style === 'destructive';
    const b = el(
      'button',
      {
        flex: stacked ? 'none' : '1',
        width: stacked ? '100%' : 'auto',
        padding: '13px 16px',
        borderRadius: '12px',
        border: 'none',
        fontSize: '15px',
        fontWeight: '600',
        cursor: 'pointer',
        background: destructive ? '#DC2626' : primary ? '#0052D4' : c.btn,
        color: destructive || primary ? '#FFFFFF' : c.text,
      },
      btn?.text || 'OK'
    );
    b.type = 'button';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      run(btn);
    });
    return b;
  };

  // Several choices (a menu) are all equal; a single action is the primary button.
  actionBtns.forEach((btn) => row.appendChild(makeButton(btn, actionBtns.length === 1 ? 'primary' : 'option')));
  if (cancelBtn) row.appendChild(makeButton(cancelBtn, 'cancel'));
  card.appendChild(row);
  overlay.appendChild(card);

  const dismiss = () => {
    if (options.cancelable === false && !cancelBtn) return;
    if (cancelBtn) run(cancelBtn);
    else if (actionBtns.length === 1 && !buttons) run(actionBtns[0]);
    else close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      dismiss();
    }
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) dismiss();
  });
  document.addEventListener('keydown', onKey, true);

  document.body.appendChild(overlay);
  const first = row.querySelector('button');
  try {
    first?.focus({ preventScroll: true });
  } catch {
    /* ignore */
  }
}

let installed = false;

export function installWebAlert() {
  if (installed || Platform.OS !== 'web' || typeof document === 'undefined') return;
  installed = true;
  Alert.alert = (title, message, buttons, options) => {
    showDialog(title ? String(title) : '', message ? String(message) : '', buttons, options);
  };
}

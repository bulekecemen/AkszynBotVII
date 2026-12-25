import { button, keyboard } from './mainMenu.js';
import { LANGS } from '../ui/messages.js';

export function referralKeyboard() {
  return keyboard([
    [button('🛒 Belanja', 'm:main'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function aiKeyboard() {
  return keyboard([
    [button('✏️ Tanya Lagi', 'ai:open')],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function leaderboardKeyboard() {
  return keyboard([
    [button('🔄 Refresh', 'lb:top')],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function langKeyboard() {
  const langButton = (code) => {
    const item = LANGS.find((lang) => lang.code === code);
    return button(`${item.flag} ${item.label}`, `lang:set:${item.code}`);
  };
  return keyboard([
    [langButton('id'), langButton('en')],
    [langButton('jv'), langButton('su')],
    [langButton('abs')],
    [langButton('max')],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

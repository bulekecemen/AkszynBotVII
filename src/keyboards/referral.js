import { button, keyboard } from './mainMenu.js';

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
  return keyboard([
    [button('🇮🇩 Bahasa Indonesia', 'lang:set:id'), button('🇬🇧 English', 'lang:set:en')],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

/**
 * Fallback microphone page, opened as a small popup window when the side panel cannot show the prompt.
 * The grant belongs to the extension origin and also applies to the offscreen document. After the answer the
 * background continues the pending start by itself and this window closes.
 */
import { MIC_FLAG_KEY, type PanelRequest } from '../messages';
import { browserMicDeps, requestMicrophone } from './mic';

const result = document.getElementById('result')!;
const ask = document.getElementById('ask') as HTMLButtonElement;

async function run(): Promise<void> {
  ask.disabled = true;
  const res = await requestMicrophone(browserMicDeps());
  if (res === 'blocked') {
    ask.disabled = false;
    result.textContent = 'İzin penceresi gösterilemedi. Düğmeye tekrar basın.';
    return;
  }
  const granted = res === 'granted';
  await chrome.storage.local.set({ [MIC_FLAG_KEY]: granted });
  result.textContent = granted
    ? 'İzin verildi. Toplantı başlıyor…'
    : 'Mikrofon kapalı — yalnızca toplantı sesi çevriliyor. İzni sonradan site ayarlarından açabilirsiniz.';
  const msg: PanelRequest = { type: 'start.continue', mic: granted ? 'granted' : 'denied' };
  await chrome.runtime.sendMessage(msg).catch(() => undefined);
  setTimeout(() => window.close(), granted ? 400 : 2500);
}

ask.addEventListener('click', () => void run());
void run(); // ask right away: one window, one decision

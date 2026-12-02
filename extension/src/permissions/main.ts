/**
 * An offscreen document cannot show the microphone prompt, so this normal extension page asks once.
 * The grant belongs to the extension origin and then also applies to the offscreen document.
 */
const result = document.getElementById('result')!;
document.getElementById('ask')!.addEventListener('click', () => {
  navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => {
      for (const t of stream.getTracks()) t.stop();
      result.textContent = 'İzin verildi. Bu sekmeyi kapatıp yan panelden toplantıyı başlatabilirsiniz.';
      void chrome.storage.local.set({ micGranted: true });
    })
    .catch(() => {
      result.textContent = 'İzin verilmedi. Toplantı yalnızca sekme sesiyle sürer. İzni adres çubuğundaki site ayarlarından açabilirsiniz.';
      void chrome.storage.local.set({ micGranted: false });
    });
});

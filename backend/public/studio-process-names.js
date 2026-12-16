const knownProcesses = new Map(Object.entries({
  'photos.exe': 'Microsoft Fotoğraflar',
  'microsoft.photos.exe': 'Microsoft Fotoğraflar',
  memcompression: 'Windows Bellek Sıkıştırma',
  'memcompression.exe': 'Windows Bellek Sıkıştırma',
  'chatgpt.exe': 'ChatGPT',
  'spotify.exe': 'Spotify',
  'chrome.exe': 'Google Chrome',
  'msedge.exe': 'Microsoft Edge',
  'firefox.exe': 'Mozilla Firefox',
  'explorer.exe': 'Windows Dosya Gezgini',
  'dwm.exe': 'Windows Masaüstü Pencere Yöneticisi',
  'taskmgr.exe': 'Windows Görev Yöneticisi',
  'svchost.exe': 'Windows Hizmet Ana Bilgisayarı',
  'discord.exe': 'Discord',
  'steam.exe': 'Steam',
  'steamwebhelper.exe': 'Steam Web Yardımcısı',
  'code.exe': 'Visual Studio Code',
  'winword.exe': 'Microsoft Word',
  'excel.exe': 'Microsoft Excel',
  'powerpnt.exe': 'Microsoft PowerPoint',
  'notepad.exe': 'Windows Not Defteri',
}));

export function processApplicationName(executableName) {
  const basename = typeof executableName === 'string' ? executableName.trim().split(/[\\/]/).pop() : '';
  return knownProcesses.get(basename?.toLowerCase()) ?? null;
}

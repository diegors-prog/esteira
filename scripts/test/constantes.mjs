// Constantes do contrato do núcleo que os testes de workflow e de chamador conferem juntos.

/** Os segredos que todo workflow com Claude declara (required: false) e que todo chamador passa por nome. */
export const SEGREDOS = Object.freeze([
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_CHAT_ID',
  'ESTEIRA_WEBHOOK_URL',
  'ESTEIRA_APP_PRIVATE_KEY',
]);

/** Os segredos de aviso: os únicos que a guarda (sem Claude) declara e que o chamador dela passa. */
export const SEGREDOS_DE_AVISO = Object.freeze(['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ESTEIRA_WEBHOOK_URL']);

/** Os segredos de um fluxo (triagem, implementar, ajustar, corrigir-ci, guarda): a guarda só tem os de aviso. */
export const segredosDoFluxo = (fluxo) => (fluxo === 'guarda' ? SEGREDOS_DE_AVISO : SEGREDOS);

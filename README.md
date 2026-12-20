# esteira

Uma ideia vira issue, a issue vira proposta, e a proposta aprovada vira um PR feito pelo Claude, tudo no GitHub
Actions do seu repositório. Revisar e fazer o merge continua com você.

A esteira roda no **seu** GitHub, com as **suas** chaves: a sua assinatura do Claude e uma GitHub App sua. Não há
servidor, e nada passa pelo autor da esteira.

## Como funciona

1. Você abre uma issue pelo formulário **Ideia**.
2. O Claude, no papel de PO, lê a ideia, pode perguntar na própria issue e escreve uma proposta, com tamanho (P, M ou
   G) e tipo (feature ou fix).
3. Você responde **aprovado**.
4. O Claude implementa numa branch `esteira/<número da issue>-<assunto>` e roda os testes. A esteira abre o PR.
5. Para pedir uma mudança, comente `@claude` e o pedido no PR ou na issue.
6. Se a CI falhar na branch da esteira, o Claude tenta corrigir, até 3 vezes.
7. Você revisa, aprova e faz o merge.

A cada passo, um aviso pode chegar no Telegram ou num webhook seu. Se um commit chegar na branch principal sem PR, a
esteira abre uma issue de alerta. Para pausar tudo, existe um freio: a variável `ESTEIRA_DESLIGADA`.

## Limites da v0.1

- Uma pessoa por repositório: só o titular dispara a esteira, com a assinatura dele.
- Repositório Node que roda os testes sem instalar pacotes.
- A esteira implementa sozinha só os tamanhos que você liberar no config (comece com P). Uma proposta G ela manda
  dividir.
- Os testes que o Claude escreve rodam com a internet aberta. O [SEGURANCA.md](SEGURANCA.md) explica o que isso
  alcança.

## Documentos

- [INSTALAR.md](INSTALAR.md): como instalar no seu repositório, passo a passo.
- [SEGURANCA.md](SEGURANCA.md): o que cada parte pode fazer, o que segura cada risco e os riscos aceitos. Leia antes
  de instalar.
- [CONTRATO.md](CONTRATO.md): o que o seu repositório e o núcleo combinam: chamadores, config, segredos, labels e
  avisos.
- [CHANGELOG.md](CHANGELOG.md): o que mudou em cada versão e o que fazer para atualizar.
- [modelos/](modelos/): os arquivos que vão no seu repositório.

Licença: [MIT](LICENSE).

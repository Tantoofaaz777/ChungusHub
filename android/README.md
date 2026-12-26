# Chungus para Android

App Kotlin + WebView com dois modos, escolhidos na primeira tela: conectar ao servidor HTTPS
usado pelo navegador, sem banco local, ou rodar o servidor no próprio celular (**Run on this
phone**, só ARM64), com os dados guardados no aparelho. No modo servidor, a interface vem da VPS.
No modo celular, ela vem dentro do APK e o app avisa quando uma resposta fica pronta.

## Instalar e testar no celular

1. Copie o APK `Chungus-Android-1.1.1.apk` para o celular e abra o arquivo para instalar.
2. Se o Android pedir, permita que o app usado para abrir o arquivo instale aplicativos.
3. Abra **Chungus**, informe o endereço HTTPS que você já usa no navegador e toque em **Connect**,
   ou toque em **Run on this phone**.
4. Faça o login normal do seu servidor, caso esteja protegido por senha.

Android 8 ou superior, com Android System WebView/Chrome atualizado. A partir da 1.0.0 o APK é uma
versão de release com assinatura própria. Quem tinha um APK de teste (0.1.x) precisa desinstalá-lo
uma vez, porque a assinatura mudou; isso apaga o endereço salvo, as escolhas de voz, as regras de
leitura (exporte antes) e os atalhos de chats.

O teste principal é abrir o mesmo chat no Android e Windows e conferir mensagens e memórias.
Depois teste teclado, Voltar, importação de PNG/JSON/ZIP, exportação e reimportação de um arquivo.
A geração continua no servidor e não mantém a CPU do celular acordada. Durante uma leitura
em voz alta, o serviço de áudio usa apenas os recursos necessários para preparar e reproduzir a fala.

### Leitura em voz alta (0.1.8)

Com o APK 0.1.8 e a interface atualizada na VPS, as ações de cada mensagem mostram
**Read aloud**. A leitura usa o motor e a voz padrão configurados no Android. A barra
abaixo da navegação permite voltar uma frase, pausar/continuar, avançar uma frase e parar.
Frases muito longas são divididas em trechos menores. A pausa preserva o ponto do áudio.
Nesta primeira versão, voz, idioma e velocidade seguem os padrões do motor do Android.

A leitura continua ao trocar de aplicativo ou apagar a tela. Os mesmos comandos ficam
disponíveis pelo player de mídia do sistema; nos Samsung compatíveis, testar também a
aparição na Now Bar e a expansão ao tocar. O visual e a disponibilidade dependem da One UI.
Não há pílula flutuante externa nem permissão de sobreposição. A notificação é somente
do player, sem notificações de novas mensagens.

O texto lido vem da mensagem original, com macros de identidade resolvidos e sem aplicar regex de display. Markdown, tags HTML, comentários HTML, reasoning e URLs de imagens não são lidos.
A fala é preparada em arquivos temporários privados, apagados ao parar, concluir ou trocar
de mensagem. Nada é enviado para uma API de áudio na VPS. Algumas vozes do próprio motor
Android podem precisar de internet; instale uma voz offline se desejar evitar isso.
A leitura para ao trocar a origem do servidor e após dez minutos em pausa.

Para testar no celular: iniciar uma leitura longa, pausar no meio de uma palavra e retomar;
voltar/avançar frases; minimizar; apagar a tela; usar os controles de mídia e da Now Bar;
receber uma interrupção de áudio e desconectar os fones. Não há reprodução automática
após encerrar o serviço/processo.

### Voz e velocidade (0.1.9)

Em **Settings → TTS**, escolha uma voz do motor padrão de TTS do Android e a velocidade
de leitura entre **0.5× e 2×**, com padrão **1×**. O filtro de idioma só reduz a lista de
vozes; não muda a seleção sozinho. As vozes indicam **Online** ou **Offline** conforme
o próprio motor. **Android default** volta à voz padrão. Não há ajuste de pitch.

As escolhas são salvas automaticamente apenas neste Android e valem na próxima leitura
iniciada com **Read aloud**, preservando a reprodução atual. O slider usa a mesma proteção
global de toque do restante do app: rolar verticalmente não ajusta a velocidade.
**Refresh voices** atualiza a lista após instalar vozes ou trocar o motor padrão nas
configurações do Android. Uma voz removida precisa ser substituída ou voltar ao padrão.
Esta página exige atualizar a interface na VPS e instalar o APK 0.1.9 ou posterior.

**Voltar:** primeiro fecha o teclado. Depois, fecha o diálogo/editor/painel mais interno,
volta à home e, por último, deixa o app em segundo plano. A integração completa depende
de publicar também os arquivos do frontend desta mudança na VPS. Com um frontend antigo,
o app ainda abre o servidor e trata os arquivos, mas a navegação interna é limitada.

Para configurar outro servidor: **Settings → Android app**. Sem acesso ao site, segure o
ícone do aplicativo no launcher e escolha **Chungus server**. Essa configuração
mantém a página atual aberta até você tocar em Connect. A interface nativa é em inglês.

Na versão 0.1.1, o contêiner nativo consome os insets depois de aplicar a proteção das
barras e do teclado. Isso evita que a WebView repita o espaçamento pelas áreas seguras CSS.
As barras de status e navegação do Android continuam visíveis.

A partir do APK 0.1.16, as duas barras usam a cor de fundo da paleta do Chungus
e os ícones se ajustam ao contraste. A troca de paleta aparece na hora, inclusive
com paletas personalizadas. O APK lê a cor que a interface já publica na página.

Na versão 0.1.2, a exportação de personagens abre o seletor de destino antes de buscar
o retrato e gerar o PNG/JSON/CHARX ou ZIP. Cancelar o seletor não gera o arquivo. Depois
de escolher o destino, a preparação e a gravação continuam com o botão Export ocupado.
Esse fluxo exige também atualizar a interface na VPS; versões anteriores continuam compatíveis.

Na versão 0.1.3, o Android informa à interface quando o app sai e volta ao primeiro plano.
A interface pausa o heartbeat e as tentativas automáticas de reconectar enquanto estiver
oculta; ao voltar, verifica o socket existente ou reconecta imediatamente se ele fechou.
Gerações continuam na VPS e são retomadas sem enviar uma segunda solicitação. Essa melhoria
também exige atualizar a interface na VPS. O Android ainda pode suspender a rede em segundo plano.

Na versão 0.1.4, os botões de copiar usam a área de transferência nativa do Android.
O app só confirma a cópia depois de gravar e conferir o próprio texto, sem depender
da confirmação da API do WebView. Textos longos são enviados em blocos com confirmação;
falhas e falta de resposta aparecem como erro. É necessário instalar o APK novo e
atualizar a interface na VPS. APKs anteriores continuam usando a cópia do navegador.

Desde a versão 0.1.5, **Share** no diálogo de exportação de personagens envia o
PNG/JSON/CHARX ou ZIP preparado para o menu de compartilhamento do Android.
**Export** salva pelo seletor de arquivos.

O app também recebe PNG/APNG, JSON e CHARX via **Compartilhar → Chungus**. O Android
guarda uma cópia privada até a interface estar aberta e autenticada. Um diálogo
mostra os arquivos e o servidor de destino; **Import** usa o importador de personagens
normal, com a opção de incluir lorebooks. Cancelar descarta só as cópias temporárias.
São aceitos até 20 arquivos pendentes, de até 128 MiB cada e 256 MiB no total.
É preciso atualizar também a interface da VPS para usar estas funções.

### Atalhos de chats

No app Android, **Chat actions → Add to home screen** pede ao launcher para fixar
um atalho com o nome do chat e o ícone do Chungus. A confirmação e a posição final
ficam com o launcher. Pedir novamente para o mesmo chat atualiza o mesmo identificador,
inclusive após renomeá-lo, em vez de criar um destino diferente.

Tocar no atalho abre o chat depois do carregamento autenticado da
interface. Também funciona com o app já aberto. Gerações em andamento continuam no
chat de origem; editores e diálogos que impedem navegação são respeitados. Um chat
excluído mostra um aviso e mantém a conversa atual. O atalho é vinculado ao servidor
onde foi criado: se você configurar outro endereço, reconecte ao servidor original
antes de usar seus atalhos. Ele não troca silenciosamente o servidor configurado.

O launcher recebe um identificador de registro privado, sem senha, cookie ou URL de
login. Reinstalar o app remove esses registros, então é necessário recriar os atalhos.
Esta função exige o APK novo e a atualização correspondente da interface na VPS;
navegadores e APKs antigos não exibem o botão.

## Abrir no Android Studio

Abra esta pasta `android/` como projeto. O Gradle usa JDK 21 (critério declarado em
`gradle/gradle-daemon-jvm.properties`) e o Android SDK 36. O SDK e o JDK já estavam instalados
no computador usado para a primeira compilação. `local.properties`, caches e APKs não são
versionados. No Android Studio, a opção de gerar APK produz `app/build/outputs/apk/debug/app-debug.apk`.

No terminal, com JDK 21 e Android SDK configurados:

```powershell
.\gradlew.bat :app:assembleDebug :app:testDebugUnitTest :app:lintDebug
```

Não é preciso executar o build web para compilar o APK: ele carrega a interface da VPS.

## Gerar o APK de release

A chave fica fora do repositório, em `%USERPROFILE%\.chungus\`. Crie-a uma única vez com
`.\scripts\create-release-key.ps1`, que pede a senha no terminal. Guarde uma cópia dessa pasta
e da senha fora deste computador: sem elas, não é possível atualizar o app instalado.

```powershell
.\gradlew.bat :app:assembleRelease
```

O resultado é `app/build/outputs/apk/release/app-release.apk`. Sem a chave, o Gradle produz um
APK sem assinatura, que o Android não instala. O CI continua compilando só a versão de depuração.

## Arquitetura

- `MainActivity.kt`: endereço, sessão WebView, teclado/insets, Voltar e seletor de importação.
- `ServerAddress.kt`: validação HTTPS e comparação exata de origem.
- `DocumentExports.kt`: seletor de destino do Android e escrita em uma thread de IO.
- `NativeShares.kt` / `SharedInbox.kt`: envio pelo Sharesheet com `FileProvider` e fila privada de arquivos recebidos.
- `assets/client.js`: adaptador dos downloads existentes (blob, data URI e HTTP da mesma origem).
- `../src/lib/services/android-client.ts`: integração opcional com a navegação web e configuração nativa.

A ponte só existe na origem HTTPS configurada e só atende ao frame principal. Links externos
abrem em outro aplicativo. Certificados inválidos são recusados. Não há permissão ampla de
armazenamento, câmera ou microfone. Importação e exportação usam o seletor de documentos do
Android. Sessões ficam no armazenamento privado do WebView e o backup automático do Android
é desativado. Credenciais de HTTP Basic Auth não são gravadas pelo código do cliente.

Exports são enviados em blocos de no máximo 48 KiB, confirmados individualmente. O arquivo
é escrito no destino escolhido, sem montar uma segunda cópia completa em base64. Cancelamentos,
navegação e falhas encerram a transferência e removem o documento parcial quando possível.
Arquivos gerados por `Blob` preservam o conteúdo original, incluindo metadados de PNG.

Não foi usado código do Aventuras ou do SillyTavern-Android. A estrutura segue as APIs
oficiais de WebView, AndroidX Activity, AndroidX WebKit e Storage Access Framework.


### Processamento do texto para leitura (0.1.9)

Em **Settings > TTS > Text processing**, adicione regras para remover palavras, frases ou padrões regex apenas da fala. A mensagem original não é alterada. As regras são locais ao aparelho, não são enviadas ao servidor e valem para todos os chats desse Android.

- As regras são aplicadas de cima para baixo, cada uma recebe o resultado da anterior. Arraste pela alça para reordenar, inclusive por toque; a área de texto continua disponível para rolagem.
- **Text** remove todas as ocorrências literais, inclusive dentro de outras palavras. **Match case** diferencia maiúsculas e minúsculas.
- **Regex** usa sintaxe JavaScript, sem delimitadores `/`, com correspondência global. Por exemplo, `\[[^\]]*\]` remove trechos entre colchetes, inclusive com quebras de linha.
- Use os switches para desativar regras sem apagá-las. Há limite de 30 regras e 1.000 caracteres por padrão.
- **Save rules** valida e salva a lista inteira, incluindo a ordem. Edições ainda não salvas não mudam a fala.
- **Preview draft rules** permite conferir o texto final usando texto simples e as regras atuais, antes de salvar. A prévia não inicia áudio.
- A execução fica em um worker descartável, com limite de tempo. Se uma regex for inválida ou demorar demais, a leitura não começa; nenhum texto sem filtragem é enviado como fallback.
- O processamento ocorre depois da conversão da mensagem original em texto simples, sem aplicar regex de display, e antes da divisão em frases. Avançar/voltar usa apenas as frases restantes. A leitura atual não é alterada por novas regras.

Atualize a interface na VPS e instale o APK 0.1.9 para disponibilizar todos esses controles.


### Nomes e lista compacta de regras (0.1.10)

As regras de **Text processing** começam recolhidas. Toque no nome para abrir o editor; apenas uma regra fica expandida por vez. Novas regras abrem seu editor automaticamente. Switch, excluir e alça de arraste continuam independentes da expansão.

No editor, **Name** define um nome opcional de até 120 caracteres. Sem nome, a lista mostra `Rule 1`, `Rule 2` etc. O nome acompanha a regra ao reordenar e é salvo com **Save rules**, no mesmo armazenamento privado do aparelho. Ele não altera a correspondência nem entra no texto falado. As regras antigas continuam válidas e não perdem seus padrões, ordem ou switches.

Instale o APK 0.1.10 e atualize a interface na VPS para salvar nomes. Em APKs anteriores, a lista compacta funciona, mas o campo de nome fica desabilitado com um aviso de atualização para evitar que a versão antiga descarte os nomes ao salvar.

### Leitura mais rápida (0.1.11)

- A conexão com o motor de voz é preparada enquanto o app está visível e reutilizada pelo player. Isso não inicia áudio, notificação de reprodução nem bloqueio de suspensão.
- Ao sair do app, a conexão é liberada se não houver leitura ativa. A leitura em segundo plano mantém a própria conexão e os controles da Now Bar.
- As regras usam um worker reutilizável, preparado antecipadamente. Os limites contra regex travado continuam ativos; as regras salvas são recarregadas a cada nova leitura.
- Os tempos reais ficam nos logs locais: `adb logcat -s ChungusTTS:D` mostra inicialização e espera pelo motor. `readingState().startup` também retorna esses tempos, sem conteúdo do chat. O console web registra `[TTS startup] rules` para carregamento das regras, espera pelo worker e processamento.
- Não houve mudança na divisão das sentenças nem no áudio gerado. A medição do motor de voz precisa ser feita no celular; o benchmark em `bun scripts/benchmark-speech-rules.ts` mede somente o processamento no computador.

### Leitura junto com música (0.1.11)

Em **Settings → TTS → Audio playback**, o switch **Play alongside other audio** permite pedir ao Android que a música continue em volume reduzido durante a leitura. Ele começa desligado, é salvo somente neste aparelho e passa a valer na próxima leitura. Outros players podem optar por pausar; o resultado depende do app de música e do Android. Ao pausar ou encerrar a leitura, o Chungus libera o foco para a música recuperar o volume.

Instale o APK 0.1.11 e atualize a VPS. APKs anteriores mostram o switch desabilitado com o aviso de atualização. As escolhas de voz, velocidade e as regras existentes são preservadas.

### Substituições no processamento de texto (0.1.13)

No editor de cada regra, **Match text** define o texto ou padrão procurado e **Replace to** define o que será lido no lugar. Deixe **Replace to** vazio para remover o trecho, como nas regras anteriores. Em **Text**, a substituição é literal. Em **Regex**, ela aceita grupos como `$1`, `$2` e `$<nome>`, além de `$&` para a correspondência inteira e `$$` para um cifrão literal.

As regras continuam aplicadas de cima para baixo, sem alterar a mensagem original. Use **Preview text** para testar e **Save rules** para salvar. As regras antigas continuam removendo texto sem precisar de mudanças. Cada substituição aceita até 1.000 caracteres; o resultado de cada etapa fica limitado a 80.000 caracteres. Texto novo criado por substituição é falado, mas fica sem destaque quando não tem uma posição exata na mensagem original; o restante mantém a sincronização.

Atualize a VPS e instale o APK 0.1.13 por cima do atual para salvar substituições. APKs anteriores mostram o campo desabilitado com um aviso de atualização.

### Exportar e importar regras de leitura

Em **Settings → TTS → Text processing**, **Export** salva o rascunho atual em `chungus-speech-rules.json` pelo seletor de arquivos do Android. O arquivo preserva nomes, ordem, padrões, substituições, maiúsculas/minúsculas e switches. Ele não inclui mensagens, voz, senha ou dados do servidor.

Use **Import** para escolher esse JSON em outro aparelho. Depois da validação, **Add to rules** adiciona ao fim da lista e **Replace rules** substitui o rascunho pela lista do arquivo. **Cancel import** mantém o rascunho atual. Confira as regras e toque em **Save rules** para aplicar ao aparelho; importar por si só não altera as regras salvas nem a leitura. Exportar também inclui edições válidas ainda não salvas.

Arquivos inválidos, versões desconhecidas, regex inválida e listas acima dos limites são recusados sem alterar as regras atuais. Ao adicionar, cada regra recebe um ID novo, então importar o mesmo arquivo não sobrescreve regras existentes. As regras continuam armazenadas apenas no aparelho.

### Destaque da frase em leitura (0.1.12)

O switch **Settings → TTS → Audio playback → Highlight current sentence** começa ligado e vale na próxima leitura. O chat e o feed de Threads destacam o trecho que está tocando com o accent do tema, usando texto preto ou branco conforme o contraste. Ao pausar, o destaque permanece na frase atual; ao parar ou terminar, ele desaparece. A tela não rola automaticamente.

O destaque respeita as palavras removidas pelas regras de TTS e fica vinculado à mensagem e ao swipe/versão de origem. Trocar de swipe ou editar o texto remove um destaque que não corresponde mais ao conteúdo. Trechos reescritos por regex de display ou com correspondência ambígua podem ficar sem destaque; a leitura continua usando o texto original tratado. A formatação e as cores originais voltam quando o destaque sai do trecho.

Atualize a VPS e instale o APK 0.1.12 por cima do atual. A sincronização usa as frases que já eram geradas, sem mudar a voz, a divisão do áudio ou a leitura em segundo plano. WebViews sem suporte à API de destaque continuam reproduzindo áudio normalmente.

## Rodar no próprio celular

Na primeira abertura o app pergunta: **Connect** a um servidor, ou **Run on this phone**. No segundo
caso ele roda o servidor com o Bun oficial para Android, incluído no APK (só ARM64; nos outros
aparelhos a opção não aparece). Dá para trocar em **Settings → Android app**. Cada modo tem os seus
dados: nada é sincronizado, e desinstalar apaga os dados do celular.

Antes de compilar, gere o conteúdo que vai no APK. Sem ele, o release falha e o debug sai sem o
modo local.

```powershell
bun scripts/android-local.ts
```

```powershell
.\android\gradlew.bat -p android :app:assembleRelease
```

A porta 4242 em `127.0.0.1` é visível a outros apps do aparelho, então o app gera um código a cada
início do servidor e só a própria WebView o recebe; pedidos sem ele levam 403.

O processador fica acordado só enquanto há uma geração (no máximo 30 minutos sem uma nova). Para
funcionar com a tela apagada, deixe a bateria do app como **Sem restrições** nas configurações do
Android.

### Leitura em voz alta nos backups

As regras de texto e as opções de voz continuam no Android, e uma cópia vai para o banco, então
entra nos backups. Ao abrir o app, o que está no banco é aplicado ao aparelho. Uma voz que não
existir nele é ignorada. Aparelhos ligados ao mesmo servidor passam a compartilhar essas opções.

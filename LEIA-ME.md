# TK Play TV · Render

Este pacote contém o site, o painel web e a API. Os arquivos ficam todos na mesma pasta.

## Instalação do painel

Use Node.js 20 ou superior. Defina `TK_ADMIN_PASSWORD` no gerenciador de segredos da hospedagem, com pelo menos 16 caracteres, e inicie com `node server.mjs`. O servidor escuta em `127.0.0.1:8080` por padrão. Use um proxy reverso com certificado HTTPS e encaminhe o domínio para essa porta. Em um contêiner, ajuste `TK_BIND` conforme a rede da hospedagem. Aponte `TK_DATA` para um diretório persistente privado e mantenha backup do arquivo de dados. Execute uma instância do serviço por diretório. As credenciais IPTV ficam nesse arquivo. Restrinja o acesso da hospedagem e dos backups.

- `/` abre o site.
- `/admin` abre o painel. Entre com usuário `admin` e a senha configurada.
- `/api/access` valida os códigos que o app consulta.

## Publicação no Render

Extraia os arquivos e envie a pasta extraída como código para o repositório ligado ao Web Service. Na configuração do serviço, deixe **Root Directory** vazio quando `package.json` e `server.mjs` estiverem na raiz do repositório. Caso estejam dentro de uma pasta, preencha com o caminho dessa pasta, por exemplo `tkplay`.

- **Runtime**: Node.
- **Build Command**: `npm run check`.
- **Start Command**: `yarn start` ou `npm start`.
- **Environment**: adicione `TK_ADMIN_PASSWORD` com pelo menos 16 caracteres. Se o serviço já tem uma senha configurada, mantenha a mesma. Remova `TK_BIND` se ele estiver definido como `127.0.0.1`.

O Render fornece a porta por `PORT` e o servidor escuta em `0.0.0.0` quando executado no Render. Após publicar, abra `https://<serviço>.onrender.com/admin` e use o usuário `admin`. No aplicativo, informe o mesmo domínio HTTPS sem `/admin`.

Para preservar os clientes, códigos e servidores entre publicações, configure um disco persistente e defina `TK_DATA` para um diretório dentro da montagem. Se já existir um banco `db.json`, preserve-o e migre-o para esse diretório antes de mudar a configuração. O plano gratuito do Render não oferece disco persistente.

## Operação

1. Salve os dois servidores. Cada um aceita URL base com usuário e senha de um serviço compatível com Xtream (`get.php`), URL de lista M3U ou conteúdo M3U carregado de um arquivo. Para endereços relativos na lista colada, informe uma URL base. Use fontes autorizadas e HTTPS quando o provedor oferecer suporte.
2. Gere um teste com nome, contato, servidor e duração. O painel mostra a criação e o vencimento no horário de Fortaleza.
3. No app, informe a origem HTTPS do painel, por exemplo `https://tv.seudominio.com.br`, e o código de acesso. Selecione um canal para reproduzir. Os formatos disponíveis dependem do dispositivo e do provedor.
4. Use Editar para mudar de servidor ou renovar o mesmo código. Use Revogar para encerrar o acesso. A configuração do servidor é consultada periodicamente pelo app.
5. Após o vencimento, o app mostra um QR Code que abre o WhatsApp (82) 99681-3027. Depois de renovar no painel, use Verificar renovação no app.

A expiração e a revogação controlam o acesso dentro do app. Como o app se conecta diretamente ao IPTV, o endereço da lista e as credenciais embutidas podem ser recuperados no dispositivo. Para impedir o uso dessas credenciais após o vencimento fora do aplicativo, controle a validade e a revogação também no seu provedor IPTV. O QR Code inicia uma conversa no WhatsApp. A equipe conclui a contratação e a renovação pelo painel.

## Compilação Android

O APK fornecido usa uma chave de teste. Para distribuição e futuras atualizações, gere uma chave de produção sob sua responsabilidade, preserve-a e assine as versões com a mesma chave. Para recompilar com JDK e Android SDK 34, configure `ANDROID_JAR`, `ANDROID_BUILD_TOOLS`, `TK_KEYSTORE`, `TK_KEY_ALIAS` e `TK_KEYSTORE_PASSWORD`. Execute `bash android/build.sh`. O APK será criado na pasta acima do projeto.

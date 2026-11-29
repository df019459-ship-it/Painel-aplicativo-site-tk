# Importação manual e diagnóstico

Os arquivos deste ZIP ficam lado a lado na pasta usada pelo Render. Para atualizar uma instalação com os arquivos na raiz, substitua `server.mjs`, `admin.html`, `admin.js` e `admin.css`. Para um projeto antigo com as pastas `admin/` e `public/`, substitua `server.mjs` na raiz e copie os três arquivos do painel para `admin/index.html`, `admin/admin.js` e `admin/admin.css`, respectivamente.

Mantenha a senha e o diretório de dados existentes. No Render, configure `TK_PUBLIC_ORIGIN=https://daniel-projeto-zumy.onrender.com`, sem `/admin`, e publique com `npm run check` no build e `npm start` na inicialização. Use armazenamento persistente para preservar `db.json` e a subpasta `catalogos`. Ao migrar `TK_DATA`, preserve ambos. O servidor aceita arquivos de até 100 MiB e 249.999 itens. A hospedagem também precisa permitir essa transferência.

1. Abra **Servidores IPTV**, escolha o servidor vinculado ao acesso e selecione **Importar arquivo M3U para o app**.
2. Escolha o arquivo `.m3u` ou `.m3u8` exportado pelo provedor. O arquivo deve começar com `#EXTM3U` e conter URLs completas dos canais. Clique em **Salvar servidor**. A lista anterior fica em uso até o novo arquivo ser validado e salvo. Para trocar, importe outro arquivo nesse servidor.
3. Use **TK Play TV 2.2** ou posterior para listas grandes. O app confere periodicamente a configuração do acesso e recebe a nova lista do painel. Também é possível usar **Recarregar lista IPTV** no app.
4. Abra **Diagnóstico IPTV** para ver itens importados, tamanho, acessos ativos, validações, transferências em andamento, entregas e falhas. A tela atualiza a cada cinco segundos. Os contadores de atividade e os eventos começam do zero após reiniciar o serviço. A lista ativa e o total de itens importados são persistidos.

O painel entrega o índice M3U ao aparelho. O aparelho reproduz os vídeos nos endereços informados no índice. Uma entrega concluída registra o envio da lista, sem verificar a reprodução de canais individuais.

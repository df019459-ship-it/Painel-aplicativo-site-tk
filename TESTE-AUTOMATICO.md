# Teste automático por aparelho

Publique os arquivos na raiz do repositório ligado ao serviço existente do Render. Se o painel já está no ar, também é possível substituir somente `server.mjs`. Mantenha `TK_ADMIN_PASSWORD` e os dados existentes. Use `npm run check` no build e `npm start` para iniciar.

Cadastre o Servidor 1 no painel ou configure `TK_TRIAL_SERVER=2` no Render para usar o Servidor 2. O padrão é 120 minutos. Configure `TK_TRIAL_MINUTES` para definir uma duração entre 1 e 1440 minutos. O teste direto dispensa telefone, SMS e Twilio.

No APK 1.4, confirme o endereço do serviço e toque em **Testar grátis**. O app envia uma representação do identificador do Android e a API registra um teste por identificador. A mesma solicitação retorna o código existente e conserva seu vencimento. O painel mostra o registro como **Teste automático**. Após vencer, o aplicativo exibe o QR Code de contratação.

Este limite é por identificador do aparelho e perfil Android. Outro dispositivo ou perfil, redefinição do aparelho e clientes modificados podem contornar essa regra. O histórico de testes verificados por SMS é preservado, mas o sistema não associa automaticamente um telefone antigo a um aparelho.

Mantenha o arquivo `db.json` em armazenamento persistente para preservar o histórico. Configure `TK_DATA` para um diretório no disco persistente e preserve o banco existente ao migrar. Execute uma instância da API por diretório de dados.

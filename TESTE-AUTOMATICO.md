# Teste automático por SMS

Publique os arquivos deste pacote na raiz do repositório do serviço existente. Mantenha o domínio e as configurações do painel. Use `npm run check` para build e `npm start` para iniciar.

No painel, cadastre o servidor IPTV que atenderá aos testes. No Render, configure as variáveis a seguir e faça o deploy.

| Variável | Finalidade |
|---|---|
| `TK_ADMIN_PASSWORD` | Senha já usada no painel. |
| `TWILIO_ACCOUNT_SID` | Account SID da conta Twilio. |
| `TWILIO_AUTH_TOKEN` | Auth Token da conta Twilio. |
| `TWILIO_VERIFY_SERVICE_SID` | SID do serviço Twilio Verify habilitado para SMS no Brasil. |
| `TK_TRIAL_SERVER` | Servidor 1 ou 2. Padrão 1. |
| `TK_TRIAL_MINUTES` | Duração de 1 a 1440 minutos. Padrão 120. |
| `TK_DATA` | Diretório do banco de dados em armazenamento persistente. Preserve e migre o `db.json` existente antes de mudar o caminho. |

As três credenciais Twilio pertencem ao ambiente do servidor. O APK não as contém. Configure limites e permissões de SMS para o Brasil na conta do provedor, que pode cobrar pelo envio. A API limita o envio a 3 SMS por hora por número e a 30 por hora por instância. O registro de testes fica no mesmo banco de dados do painel. Mantenha uma instância da API por diretório de dados e preserve esse diretório entre deploys, reinícios e restaurações. No Render, para esse formato de banco, use um serviço com disco persistente.

No APK 1.3, toque em **Testar grátis**, digite seu celular brasileiro com DDD, receba o SMS e confirme o código. O painel lista o acesso em **Clientes e acessos** como **Teste automático**, com o telefone e a validade. Após confirmar outro SMS com o mesmo telefone, o aplicativo recupera o acesso registrado, inclusive se estiver vencido ou revogado. Uma renovação pode ser feita pela equipe no painel.

Para testar em Android TV, digite no controle remoto o número e depois o código recebido no celular. Se mudar de aparelho, confirme o mesmo número para recuperar o acesso existente.

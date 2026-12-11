"""Leva os segredos do repositorio para as variaveis secretas das funcoes do Neon.

Nunca imprime valor nenhum: so o nome da variavel e o resultado da chamada.
O deploy do Neon mescla, entao variavel nao enviada continua como esta.
"""
import json, os, sys, urllib.request

API = os.environ["NEON_API_KEY"]
PROJ = os.environ["NEON_PROJECT_ID"]
BRANCH = os.environ["NEON_BRANCH_ID"]

# quais variaveis cada funcao precisa
FUNCOES = {
    "portal": ["ADMIN_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
               "ML_CLIENT_ID", "ML_REDIRECT_URI", "GOOGLE_CLIENT_ID"],
    "mlauth": ["ADMIN_KEY", "ML_CLIENT_ID", "ML_CLIENT_SECRET", "ML_REDIRECT_URI",
               "TELEGRAM_BOT_TOKEN"],
    "central": ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
                "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"],
}

LIMITE = "----------PecaEProntoSegredos"
falhou = False

for slug, nomes in FUNCOES.items():
    env = {n: os.environ[n] for n in nomes if os.environ.get(n)}
    if not env:
        print(f"{slug}: nenhum segredo novo, pulando")
        continue
    corpo = (
        f"--{LIMITE}\r\n"
        'Content-Disposition: form-data; name="environment"\r\n\r\n'
        f"{json.dumps(env)}\r\n"
        f"--{LIMITE}--\r\n"
    ).encode()
    url = (f"https://console.neon.tech/api/v2/projects/{PROJ}"
           f"/branches/{BRANCH}/functions/{slug}/deployments")
    req = urllib.request.Request(url, data=corpo, method="POST", headers={
        "Authorization": f"Bearer {API}",
        "Content-Type": f"multipart/form-data; boundary={LIMITE}",
    })
    try:
        with urllib.request.urlopen(req) as r:
            d = json.load(r)
        dep = d.get("active_deployment") or d.get("current_deployment") or d
        print(f"{slug}: {dep.get('status')} — variaveis agora: {sorted(dep.get('environment') or [])}")
    except Exception as e:
        falhou = True
        print(f"{slug}: FALHOU ({e.__class__.__name__})")

sys.exit(1 if falhou else 0)

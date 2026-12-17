"""Local SMTP sink. Never sends mail outside the computer."""
import asyncio, os, time
from pathlib import Path
from aiosmtpd.controller import Controller
class Sink:
    async def handle_DATA(self,server,session,envelope):
        p=Path('mailbox');p.mkdir(exist_ok=True)
        (p/f'{time.time_ns()}.eml').write_bytes(envelope.original_content)
        return '250 Stored locally'
if __name__=='__main__':
    port=int(os.getenv('SMTP_PORT','1025'))
    if not 1024 <= port <= 65535:raise ValueError('Invalid local SMTP_PORT')
    c=Controller(Sink(),hostname='127.0.0.1',port=port);c.start()
    print(f'Local SMTP 127.0.0.1:{port}',flush=True)
    try:asyncio.run(asyncio.Event().wait())
    except KeyboardInterrupt:c.stop()

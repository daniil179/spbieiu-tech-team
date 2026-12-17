"""Meaningful boundary tests for server assertions, no external services."""
import base64, hashlib, hmac, importlib.util, json, time
from pathlib import Path
import pytest
ROOT=Path(__file__).resolve().parents[1]
KEY='isolated-test-key-not-a-production-secret'
@pytest.fixture(params=['integration/identity.py','services/core/app/unified_identity.py','services/daniil/unified_identity.py'])
def verifier(request,monkeypatch):
    monkeypatch.setenv('UNIFIED_SERVICE_KEY',KEY)
    spec=importlib.util.spec_from_file_location('identity_under_test',ROOT/request.param)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module.verify

def token(**changes):
    claim={'sub':'egor:user:1','role':'student','name':'Synthetic Student','aud':'core',
           'method':'GET','path':'/me','exp':int(time.time())+30}
    claim.update(changes)
    body=base64.urlsafe_b64encode(json.dumps(claim).encode()).decode().rstrip('=')
    return body+'.'+hmac.new(KEY.encode(),body.encode(),hashlib.sha256).hexdigest()

def test_valid_identity(verifier):
    assert verifier(token(),'core','GET','/me')['sub']=='egor:user:1'

@pytest.mark.parametrize('changes',[{'aud':'ideas'},{'method':'POST'},{'path':'/admin/audit'},
    {'exp':0},{'exp':9999999999},{'role':'root'},{'sub':'1'},{'sub':'egor:user:0'}])
def test_bound_claims_rejected(verifier,changes):
    with pytest.raises(ValueError):verifier(token(**changes),'core','GET','/me')

def test_signature_tampering_rejected(verifier):
    with pytest.raises(ValueError):verifier(token()[:-1]+'x','core','GET','/me')

def test_oversize_assertion_rejected(verifier):
    with pytest.raises(ValueError):verifier('x'*16001,'core','GET','/me')

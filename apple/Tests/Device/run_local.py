"""Run only the TEST Mac reader fixture. Copy the source before adding TEST data."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile

APPLE = Path(__file__).resolve().parents[2]
SOURCE = APPLE.parent


def require(ok, problem):
    if not ok:
        raise SystemExit('TEST stop. ' + problem)


def run(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, text=True, timeout=90)


def stage(tmp):
    work = tmp / 'apple'
    shutil.copytree(APPLE / 'Tests/Device', work / 'Tests/Device')
    shutil.copytree(APPLE / 'Shared', work / 'Shared')
    shutil.copytree(SOURCE / 'public', tmp / 'public')
    shutil.copyfile(APPLE / 'project.yml', work / 'project.yml')
    spec = (work / 'project.yml').read_text()
    for name in re.findall(r'^ *- path: \.\./([a-zA-Z0-9-]+\.cjs)$', spec, re.M):
        shutil.copyfile(SOURCE / name, tmp / name)
    fixture = work / 'Tests/Device'
    shutil.copyfile(fixture / 'LocalMac.yml', work / 'LocalMac.yml')
    with (work / 'Shared/Device/DeviceMailbox.swift').open('a') as source:
        source.write('\n' + (fixture / 'LocalFixture.swift').read_text())
    run('xcodegen', 'generate', '--spec', 'LocalMac.yml', cwd=work)
    return work


def verify(result, log):
    require('TEST device reader, body, button, accounts, toolbar and editor passed' in log.read_text(),
            'missing reader evidence')
    counts = json.loads(run('xcrun','xcresulttool','get','test-results','summary','--path',result))
    require(counts['totalTestCount'] == counts['passedTests'] == 1, 'unexpected test results')
    dest = result.parent/'captures'
    run('xcrun','xcresulttool','export','attachments','--path',result,'--output-path',dest)
    for case in json.loads((dest/'manifest.json').read_text()):
        for entry in case['attachments']:
            match = re.match(r'TEST-([0-9]{2}-[A-Za-z]+)', entry['suggestedHumanReadableName'])
            if match:
                src = dest/entry['exportedFileName']
                require(src.suffix == '.png', 'unexpected capture')
                shutil.copyfile(src,result.parent/(match[1]+'.png'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',required=True,type=Path)
    out = parser.parse_args().output.resolve()
    os.umask(0o077)
    require(out != SOURCE and SOURCE not in out.parents, 'choose a new folder outside the repository')
    require(not any(Path(line.strip()).name == 'xcodebuild'
                    for line in run('ps','-Ac','-o','comm').splitlines()), 'another Xcode job is active')
    out.mkdir(parents=True)
    result,log = out/'Local.xcresult', out/'local.log'
    print('TEST outputs',out,flush=True)
    with tempfile.TemporaryDirectory(prefix='Dayfold-Local-TEST-') as scratch:
        isolated = stage(Path(scratch))
        nonce = secrets.token_hex(6)
        setting = 'TEST_DAYFOLD='+nonce
        settings=json.loads(run('xcodebuild','-project','Dayfold.xcodeproj','-target','Dayfold-macOS',
                                 '-configuration','Debug','-showBuildSettings','-json',setting,cwd=isolated))
        require(len(settings) == 1 and settings[0]['buildSettings']['PRODUCT_BUNDLE_IDENTIFIER']
                == 'org.dayfold.mail.TESTLocal.t'+nonce, 'unexpected host')
        with log.open('w') as stream:
            run_test=subprocess.run(['xcodebuild','test','-project','Dayfold.xcodeproj','-scheme','LocalReader',
                '-destination','platform=macOS,arch=arm64','-derivedDataPath',Path(scratch)/'DerivedData',
                '-parallel-testing-enabled','NO','-only-testing:LocalMac','-resultBundlePath',result,
                'CODE_SIGN_IDENTITY=-','CODE_SIGNING_REQUIRED=NO',setting],cwd=isolated,stdout=stream,
                stderr=subprocess.STDOUT,timeout=780)
        require(run_test.returncode == 0,'reader test failed. See local.log')
        verify(result,log)
        print('TEST PASS Mac reader, body, button, accounts, toolbar and editor')


if __name__ == '__main__':
    main()

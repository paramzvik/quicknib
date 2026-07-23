const { execFileSync } = require('child_process');

module.exports = async function (context) {
  const appPath = `${context.appOutDir}/${context.packager.appInfo.productFilename}.app`;
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath]);
};

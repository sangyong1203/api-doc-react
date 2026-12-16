module.exports = {
  packagerConfig: {
    name: 'APIDOC',
    executableName: 'APIDOC',
    appBundleId: 'dev.apidoc.desktop',
    asar: true,
    // Forge가 개발 의존성을 제거하고 Main에서 사용하는 MCP SDK의 런타임 의존성을 유지합니다.
    ignore: (filePath) => filePath !== '' && !/^\/(package\.json$|dist($|\/)|dist-electron($|\/)|node_modules($|\/))/.test(filePath.replaceAll('\\', '/')),
  },
  makers: [],
}

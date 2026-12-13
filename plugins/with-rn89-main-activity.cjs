const { withMainActivity } = require('expo/config-plugins')

// RN 0.89 removed fabricEnabled, but the Expo SDK 58 template still
// passes it. Drop it so prebuild compiles on RN 0.89.
function withRn89MainActivity(config) {
  return withMainActivity(config, (config) => {
    const { modResults } = config
    if (!modResults.contents.includes('fabricEnabled')) {
      return config
    }
    const contents = modResults.contents
      .replace(
        /^import com\.facebook\.react\.defaults\.DefaultNewArchitectureEntryPoint\.fabricEnabled\n/m,
        ''
      )
      .replace(
        /object : DefaultReactActivityDelegate\(\s*this,\s*mainComponentName,?\s*fabricEnabled\s*\)/,
        'object : DefaultReactActivityDelegate(\n              this,\n              mainComponentName\n          )'
      )
      .replace(
        'which allows you to enable New Architecture with a single boolean flags [fabricEnabled]',
        'which enables the New Architecture'
      )
    return { ...config, modResults: { ...modResults, contents } }
  })
}

module.exports = withRn89MainActivity

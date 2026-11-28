import { markStartup } from './src/startup'
import 'react-native-gesture-handler'
import { registerRootComponent } from 'expo'
import { AppRegistry } from 'react-native'
import App from './App'

markStartup('bundle')
// The quick sheets are rare, so their module graphs load only when they open.
AppRegistry.registerComponent('quickNote', () => require('./src/QuickNote').default)
AppRegistry.registerComponent('quickAppend', () => require('./src/QuickAppend').default)
AppRegistry.registerComponent('shareTarget', () => require('./src/ShareTarget').default)
AppRegistry.registerComponent('typImport', () => require('./src/TypImport').default)
registerRootComponent(App)

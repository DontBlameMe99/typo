import { markStartup } from './src/theme/startup'
import 'react-native-gesture-handler'
import { registerRootComponent } from 'expo'
import { AppRegistry } from 'react-native'
import App from './src/app/App'

markStartup('bundle')
AppRegistry.registerComponent('quickNote', () => require('./src/app/quick/QuickNote').default)
AppRegistry.registerComponent('quickAppend', () => require('./src/app/quick/QuickAppend').default)
AppRegistry.registerComponent('shareTarget', () => require('./src/app/share/ShareTarget').default)
AppRegistry.registerComponent('typImport', () => require('./src/app/share/TypImport').default)
registerRootComponent(App)

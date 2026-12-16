import { Trans } from '@lingui/react/macro'
import './App.css'

// The app name is the brand, the same in every locale.
const APP_NAME = 'FastStudy'

export default function App() {
  return (
    <main className="app">
      <h1 className="app__title">{APP_NAME}</h1>
      <p className="app__lead">
        <Trans>Follow your lectures from your phone while FastStudy runs on your computer.</Trans>
      </p>
    </main>
  )
}

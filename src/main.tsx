import { createRoot } from 'react-dom/client'
import App from './App'
import { ResidentRoot } from './resident'
import './styles/app.css'

createRoot(document.getElementById('root')!).render(
  <ResidentRoot><App /></ResidentRoot>,
)

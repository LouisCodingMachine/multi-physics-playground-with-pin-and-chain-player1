import React from 'react';
import PhysicsCanvas from './components/PhysicsCanvas';
import { SocketProvider } from './context/SocketContext';
import { IS_PLAYER_ONE } from './config';

function App() {
  return (
    <div className="min-h-screen bg-gray-100 flex items-center justify-center p-8">
      <SocketProvider>
        <PhysicsCanvas isPlayerOne={IS_PLAYER_ONE} />
      </SocketProvider>
    </div>
  );
}

export default App;

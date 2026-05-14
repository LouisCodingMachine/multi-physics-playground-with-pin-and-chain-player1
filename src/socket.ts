import { io, Socket } from 'socket.io-client';
import { SOCKET_URL } from './config';

export const socket: Socket = io(SOCKET_URL, {
  autoConnect: true,
});

socket.on('connect', () => {
  console.log(`Connected to WebSocket server: ${SOCKET_URL}`);
});

socket.on('disconnect', () => {
  console.log('Disconnected from WebSocket server');
});

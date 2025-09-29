const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "http://localhost:5173",
    methods: ["GET", "POST"]
  }
});

app.use(cors());
app.use(express.json());

// Store poll data
let currentPoll = null;
let pollHistory = [];
let participants = new Map();
let pollResults = new Map();
let messages = [];

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Join as teacher
  socket.on('join-teacher', () => {
    socket.join('teachers');
    socket.emit('current-poll', currentPoll);
    socket.emit('poll-history', pollHistory);
    socket.emit('participants-count', participants.size);
  });

  // Join as student
  socket.on('join-student', (studentData) => {
    const studentId = uuidv4();
    participants.set(socket.id, {
      id: studentId,
      name: studentData.name,
      socketId: socket.id
    });
    
    socket.join('students');
    socket.emit('student-joined', { id: studentId });
    
    // Send current poll if exists
    if (currentPoll) {
      socket.emit('new-poll', currentPoll);
    }
    
    // Update participants count for teachers
    io.to('teachers').emit('participants-count', participants.size);
    io.to('teachers').emit('participants-list', Array.from(participants.values()));
  });

  // Create new poll
  socket.on('create-poll', (pollData) => {
    if (currentPoll && !currentPoll.completed) {
      socket.emit('error', 'A poll is already in progress');
      return;
    }

    currentPoll = {
      id: uuidv4(),
      question: pollData.question,
      options: pollData.options,
      timeLimit: pollData.timeLimit || 60,
      createdAt: new Date(),
      completed: false,
      responses: new Map()
    };

    pollResults.clear();
    
    // Initialize results for each option
    pollData.options.forEach(option => {
      pollResults.set(option, []);
    });

    // Send poll to all students
    io.to('students').emit('new-poll', currentPoll);
    io.to('teachers').emit('poll-created', currentPoll);

    // Auto-complete poll after time limit
    setTimeout(() => {
      if (currentPoll && currentPoll.id === pollData.id) {
        completePoll();
      }
    }, (pollData.timeLimit || 60) * 1000);
  });

  // Submit poll response
  socket.on('submit-response', (responseData) => {
    if (!currentPoll || currentPoll.completed) {
      socket.emit('error', 'No active poll');
      return;
    }

    const participant = participants.get(socket.id);
    if (!participant) {
      socket.emit('error', 'Participant not found');
      return;
    }

    // Check if already responded
    if (currentPoll.responses.has(participant.id)) {
      socket.emit('error', 'Already responded to this poll');
      return;
    }

    // Record response
    currentPoll.responses.set(participant.id, responseData.selectedOption);
    
    // Update results
    if (pollResults.has(responseData.selectedOption)) {
      pollResults.get(responseData.selectedOption).push(participant.id);
    }

    // Send updated results to teachers
    sendLiveResults();

    // Check if all participants have responded
    if (currentPoll.responses.size === participants.size && participants.size > 0) {
      completePoll();
    }
  });

  // Get poll results
  socket.on('get-results', () => {
    if (currentPoll) {
      const results = calculateResults();
      socket.emit('poll-results', results);
    }
  });

  // Chat messages
  socket.on('send-message', (messageData) => {
    const participant = participants.get(socket.id);
    const message = {
      id: uuidv4(),
      text: messageData.text,
      sender: participant ? participant.name : 'Teacher',
      isTeacher: !participant,
      timestamp: new Date()
    };
    
    messages.push(message);
    io.emit('new-message', message);
  });

  socket.on('get-messages', () => {
    socket.emit('chat-history', messages);
  });

  // Handle disconnect
  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    
    if (participants.has(socket.id)) {
      participants.delete(socket.id);
      io.to('teachers').emit('participants-count', participants.size);
      io.to('teachers').emit('participants-list', Array.from(participants.values()));
    }
  });
});

function completePoll() {
  if (!currentPoll) return;
  
  currentPoll.completed = true;
  const results = calculateResults();
  
  // Add to history
  pollHistory.push({
    ...currentPoll,
    results: results,
    completedAt: new Date()
  });

  // Send results to all connected clients
  io.emit('poll-completed', results);
}

function sendLiveResults() {
  if (!currentPoll) return;
  
  const results = calculateResults();
  io.to('teachers').emit('live-results', results);
}

function calculateResults() {
  if (!currentPoll) return null;

  const totalResponses = currentPoll.responses.size;
  const results = {
    pollId: currentPoll.id,
    question: currentPoll.question,
    totalResponses,
    totalParticipants: participants.size,
    options: []
  };

  currentPoll.options.forEach(option => {
    const votes = pollResults.get(option) || [];
    const percentage = totalResponses > 0 ? Math.round((votes.length / totalResponses) * 100) : 0;
    
    results.options.push({
      option: option,
      votes: votes.length,
      percentage: percentage,
      voters: votes.map(voterId => {
        const participant = Array.from(participants.values()).find(p => p.id === voterId);
        return participant ? participant.name : 'Unknown';
      })
    });
  });

  return results;
}

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
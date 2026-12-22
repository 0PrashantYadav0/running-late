const at = (hours, minutes) => hours * 60 + minutes;

export const sampleMeta = {
  name: 'Harbour Conf',
  dayStart: at(9, 0),
  dayEnd: at(17, 30),
  rooms: [
    { name: 'Main Hall', capacity: 400 },
    { name: 'Harbour Room', capacity: 120 },
    { name: 'Studio', capacity: 60 },
  ],
  sample: true,
};

const session = (title, start, duration, minDuration, room, people, attendees, fixed = false) =>
  ({ title, start, duration, minDuration, room, people, attendees, fixed });

export const sampleSessions = [
  session('Opening keynote', at(9, 0), 45, 30, 'Main Hall', ['Mateo Villanueva'], 380),
  session('Designing for the slowest connection', at(9, 50), 50, 35, 'Main Hall', ['Asha Rao'], 260),
  session('Ask the keynote speaker', at(9, 50), 30, 30, 'Harbour Room', ['Mateo Villanueva'], 90),
  session('Lightning talks', at(9, 50), 25, 20, 'Studio', ['Yusuf Demir', 'Grace Mutua'], 50),
  session('Workshop: accessible forms', at(10, 20), 45, 45, 'Harbour Room', ['Nadia Petrova'], 45),
  session('Panel: who owns reliability?', at(10, 45), 60, 45, 'Main Hall', ['Kwame Boateng', 'Ingrid Solheim'], 300),
  session('Testing on real devices', at(11, 10), 45, 30, 'Harbour Room', ['Daniel Okafor'], 100),
  session('Lunch', at(12, 30), 45, 45, 'Main Hall', [], 380, true),
  session('Lessons from a failed migration', at(13, 20), 50, 35, 'Main Hall', ['Leila Haddad'], 240),
  session('Small teams, long roadmaps', at(13, 20), 45, 30, 'Harbour Room', ['Ingrid Solheim'], 110),
  session('Hands-on: maps without tears', at(13, 20), 60, 45, 'Studio', ['Mei Tanaka'], 40),
  session('Livestream: product panel', at(14, 30), 45, 45, 'Main Hall', ['Asha Rao', 'Daniel Okafor', 'Mei Tanaka'], 350, true),
  session('Writing runbooks people read', at(15, 30), 45, 30, 'Harbour Room', ['Kwame Boateng', 'Grace Mutua'], 80),
  session('Closing session: what we heard', at(16, 45), 40, 25, 'Main Hall', ['Mateo Villanueva'], 350),
];

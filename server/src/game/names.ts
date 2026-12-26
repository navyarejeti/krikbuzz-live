// Fictional squads for the demo match. No real players are named.
// Batters are the 11 names; bowlers are the last five of the same squad.

const BLUE = [
  'Aarav Shah', 'Vihaan Rao', 'Ishan Mehta', 'Kabir Nair', 'Rohan Iyer', 'Dev Kapoor',
  'Yash Malik', 'Arnav Gill', 'Tanmay Joshi', 'Samar Das', 'Ravi Teja',
];

const RED = [
  'Karan Verma', 'Aditya Bose', 'Nikhil Sinha', 'Farhan Ali', 'Rahul Pillai', 'Siddharth Dey',
  'Varun Khanna', 'Harsh Bedi', 'Pranav Kulkarni', 'Om Trivedi', 'Manav Saxena',
];

export const TEAM_NAMES = ['Blue Tigers', 'Red Falcons'];
export const matchPlayers = [...BLUE, ...RED];

// Innings 1: Blue Tigers bat, Red Falcons bowl. Innings 2 swaps the sides.
export function sidesFor(innings: number): { batting: string[]; bowling: string[] } {
  const blue = { batting: BLUE, bowling: RED.slice(6) };
  const red = { batting: RED, bowling: BLUE.slice(6) };
  return innings === 1 ? blue : red;
}

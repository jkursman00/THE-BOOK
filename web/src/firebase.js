// Bundled into web/vendor/firebase.js by `npm run build`.
export { initializeApp } from 'firebase/app';
export {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut, updateProfile,
} from 'firebase/auth';
export {
  getFirestore, connectFirestoreEmulator, doc, collection, query, where, onSnapshot, getDoc, setDoc,
  updateDoc, writeBatch, runTransaction, increment, serverTimestamp, Timestamp, deleteField,
} from 'firebase/firestore';
